-- Close the original client-supplied owner boundary before the server-only release.
drop policy if exists "RenoAI owner access to properties" on public.reno_properties;
drop policy if exists "RenoAI owner access to requests" on public.reno_requests;
drop policy if exists "RenoAI owner uploads evidence" on storage.objects;
drop policy if exists "RenoAI owner reads evidence" on storage.objects;
drop policy if exists "RenoAI owner deletes evidence" on storage.objects;
create policy "RenoAI evidence requires a server grant" on storage.objects as restrictive
  for all to anon, authenticated
  using (bucket_id <> 'repair-evidence')
  with check (bucket_id <> 'repair-evidence');
drop function if exists public.reno_request_owner();
revoke all on table public.reno_properties, public.reno_requests from public, anon, authenticated;
grant select, insert, update, delete on table public.reno_properties, public.reno_requests to service_role;

alter table public.reno_properties
  add column if not exists deleted_at timestamptz,
  add column if not exists revision integer not null default 1,
  add column if not exists mutation_id text;
alter table public.reno_requests
  add column if not exists deleted_at timestamptz,
  add column if not exists revision integer not null default 1,
  add column if not exists mutation_id text;

update storage.buckets
set public = false, file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
where id = 'repair-evidence';

create table public.reno_accounts (
  account_id text primary key,
  owner_id text not null unique,
  quota_id text not null unique
);
alter table public.reno_accounts enable row level security;
revoke all on table public.reno_accounts from public, anon, authenticated;
grant select on table public.reno_accounts to service_role;

create table public.reno_evidence_objects (
  path text primary key,
  owner_id text not null,
  request_id text not null,
  bytes bigint not null check (bytes > 0),
  declared_bytes bigint,
  content_type text,
  state text not null check (state in ('reserved', 'ready', 'cancelled', 'deleting', 'legacy')),
  token_expires_at timestamptz,
  verification_attempts integer not null default 0,
  verify_after timestamptz not null default '-infinity',
  created_at timestamptz not null default now(),
  cleanup_after timestamptz not null default now(),
  cleanup_attempts integer not null default 0
);
create index reno_evidence_owner_request on public.reno_evidence_objects (owner_id, request_id, state);
alter table public.reno_evidence_objects enable row level security;
revoke all on table public.reno_evidence_objects from public, anon, authenticated;
grant select, update, delete on table public.reno_evidence_objects to service_role;

-- Leave existing objects at their original paths. Late use of an old signed token is
-- reconciled by the same inventory step when the cleanup worker runs.
create function public.reno_inventory_evidence(p_limit integer default null)
returns void
language sql
set search_path = ''
as $$
  insert into public.reno_evidence_objects (path, owner_id, request_id, bytes, state, created_at, cleanup_after)
  select o.name, split_part(o.name, '/', 1), split_part(o.name, '/', 2),
    case when (o.metadata->>'size') ~ '^[0-9]{1,12}$'
      then greatest((o.metadata->>'size')::bigint, 1) else 26214400 end,
    'legacy', o.created_at, greatest(now(), o.created_at + interval '2 hours 5 minutes')
  from storage.objects o
  where o.bucket_id = 'repair-evidence'
    and not exists (select 1 from public.reno_evidence_objects e where e.path = o.name)
  order by o.created_at, o.name
  limit p_limit
  on conflict (path) do nothing;
$$;
select public.reno_inventory_evidence();

create function public.reno_resolve_account(p_account_id text, p_legacy_owner_id text, p_legacy_quota_id text)
returns table (owner_id text, quota_id text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_owner_id text := p_account_id;
  v_quota_id text := p_account_id;
begin
  if p_account_id is null or p_account_id !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid account identity';
  end if;
  return query select a.owner_id, a.quota_id from public.reno_accounts a where a.account_id = p_account_id;
  if found then return; end if;

  perform pg_catalog.pg_advisory_xact_lock(84350914);
  return query select a.owner_id, a.quota_id from public.reno_accounts a where a.account_id = p_account_id;
  if found then return; end if;

  if p_legacy_owner_id ~ '^[0-9a-f]{64}$'
    and not exists (select 1 from public.reno_accounts a where a.owner_id = p_legacy_owner_id)
    and (
      exists (select 1 from public.reno_properties p where p.owner_id = p_legacy_owner_id)
      or exists (select 1 from public.reno_requests r where r.owner_id = p_legacy_owner_id)
      or exists (select 1 from public.reno_evidence_objects e where e.owner_id = p_legacy_owner_id)
    ) then
    v_owner_id := p_legacy_owner_id;
  end if;
  if p_legacy_quota_id ~ '^[0-9a-f]{64}$'
    and not exists (select 1 from public.reno_accounts a where a.quota_id = p_legacy_quota_id)
    and exists (select 1 from public.reno_qwen_calls q where q.account_id = p_legacy_quota_id) then
    v_quota_id := p_legacy_quota_id;
  end if;
  insert into public.reno_accounts (account_id, owner_id, quota_id) values (p_account_id, v_owner_id, v_quota_id);
  return query select v_owner_id, v_quota_id;
end;
$$;

create function public.reno_owned_media_path(p_owner_id text, p_request_id text, p_path text)
returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce(
    split_part(p_path, '/', 1) = p_owner_id and split_part(p_path, '/', 2) = p_request_id
    and p_path ~ '^[0-9a-f]{64}/[A-Za-z0-9_-]{1,128}/[0-9a-f-]{36}\.[a-z0-9]{1,8}$',
    false
  );
$$;

create function public.reno_data_has_media(p_data jsonb, p_group text, p_path text)
returns boolean
language sql immutable
set search_path = ''
as $$
  select coalesce((p_data #> array['evidence', p_group]) @> jsonb_build_array(jsonb_build_object('storage_path', p_path)), false);
$$;

create function public.reno_normalize_legacy_evidence(p_owner_id text, p_request_id text, p_evidence jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_result jsonb := p_evidence;
  v_group text;
  v_items jsonb;
  v_item jsonb;
  v_path text;
  v_legacy_path text;
begin
  if jsonb_typeof(p_evidence) is distinct from 'object' then return p_evidence; end if;
  foreach v_group in array array['photos', 'videos'] loop
    if jsonb_typeof(p_evidence->v_group) is distinct from 'array' then continue; end if;
    v_items := '[]'::jsonb;
    for v_item in select value from jsonb_array_elements(p_evidence->v_group) loop
      if jsonb_typeof(v_item) = 'object' then
        v_path := v_item->>'storage_path';
        if not public.reno_owned_media_path(p_owner_id, p_request_id, v_path) then
          v_legacy_path := substring(v_item->>'storage_url' from '/storage/v1/object/sign/repair-evidence/([^?]+)');
          if public.reno_owned_media_path(p_owner_id, p_request_id, v_legacy_path) and exists (
            select 1 from public.reno_evidence_objects e
            where e.owner_id = p_owner_id and e.request_id = p_request_id and e.path = v_legacy_path
          ) then
            v_item := v_item || jsonb_build_object('storage_path', v_legacy_path);
          else
            v_item := v_item - 'storage_path';
          end if;
        end if;
        v_item := v_item - 'storage_url' - 'thumbnail_url';
      end if;
      v_items := v_items || jsonb_build_array(v_item);
    end loop;
    v_result := jsonb_set(v_result, array[v_group], v_items);
  end loop;
  return v_result;
end;
$$;

update public.reno_requests r
set data = jsonb_set(r.data, '{evidence}',
  public.reno_normalize_legacy_evidence(r.owner_id, r.id, r.data->'evidence'))
where jsonb_typeof(r.data->'evidence') = 'object';
update public.reno_requests r
set data = jsonb_set(r.data, '{project,evidence}',
  public.reno_normalize_legacy_evidence(r.owner_id, r.id, r.data #> '{project,evidence}'))
where jsonb_typeof(r.data #> '{project,evidence}') = 'object';

-- This is called inside the record CAS transaction, after taking the same
-- advisory lock used by reservation, confirmation, cancellation and cleanup.
create function public.reno_evidence_paths_allowed(p_owner_id text, p_request_id text, p_data jsonb)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_current jsonb;
  v_group text;
  v_item jsonb;
  v_items jsonb;
  v_path text;
  v_seen text[] := array[]::text[];
begin
  select data into v_current from public.reno_requests
    where owner_id = p_owner_id and id = p_request_id and deleted_at is null;
  foreach v_group in array array['photos', 'videos'] loop
    v_items := p_data #> array['evidence', v_group];
    if jsonb_typeof(v_items) is distinct from 'array' then return false; end if;
    if jsonb_array_length(v_items) > (case when v_group = 'photos' then 2 else 100 end) then return false; end if;

    for v_item in select value from jsonb_array_elements(v_items) loop
      v_path := v_item->>'storage_path';
      if not public.reno_owned_media_path(p_owner_id, p_request_id, v_path) or v_path = any(v_seen) then
        return false;
      end if;
      if not public.reno_data_has_media(v_current, v_group, v_path) and (
        v_group <> 'photos' or not exists (
          select 1 from public.reno_evidence_objects e
          where e.owner_id = p_owner_id and e.request_id = p_request_id and e.path = v_path and e.state = 'ready'
        )
      ) then
        return false;
      end if;
      v_seen := array_append(v_seen, v_path);
    end loop;
  end loop;
  return true;
end;
$$;

create function public.reno_reserve_evidence(
  p_owner_id text, p_request_id text, p_path text, p_content_type text, p_declared_bytes bigint,
  p_account_limit bigint, p_site_limit bigint
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_data jsonb;
  v_photos integer;
  v_pending integer;
  v_account_bytes bigint;
  v_site_bytes bigint;
begin
  if not public.reno_owned_media_path(p_owner_id, p_request_id, p_path)
    or p_content_type is null or p_content_type not in ('image/jpeg','image/png','image/webp')
    or p_declared_bytes is null or p_declared_bytes not between 1 and 5242880
    or coalesce(p_account_limit, 0) < 1 or coalesce(p_site_limit, 0) < 1 then
    raise exception 'Invalid evidence reservation';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(84350913);
  select r.data into v_data
    from public.reno_requests r
    join public.reno_properties p on p.owner_id = r.owner_id and p.id = r.data->>'property_id' and p.deleted_at is null
    where r.owner_id = p_owner_id and r.id = p_request_id and r.deleted_at is null and r.data->>'status' = 'draft';
  if not found then return 'not_found'; end if;

  select count(*) into v_pending from public.reno_evidence_objects e
  where e.owner_id = p_owner_id and e.request_id = p_request_id and e.state in ('reserved', 'ready')
    and not public.reno_data_has_media(v_data, 'photos', e.path);

  v_photos := case when jsonb_typeof(v_data #> '{evidence,photos}') = 'array'
    then jsonb_array_length(v_data #> '{evidence,photos}') else 0 end;
  if v_photos + v_pending >= 2 then return 'photo_limit'; end if;

  select coalesce(sum(used_bytes) filter (where owner_id = p_owner_id), 0), coalesce(sum(used_bytes), 0)
    into v_account_bytes, v_site_bytes
    from (
      select e.owner_id,
        case when e.token_expires_at > now() then greatest(e.bytes, 5242880) else e.bytes end as used_bytes
      from public.reno_evidence_objects e
    ) accounted;
  -- The bucket accepts files up to 5 MiB regardless of the browser's declared size.
  if v_account_bytes + 5242880 > p_account_limit then return 'account_limit'; end if;
  if v_site_bytes + 5242880 > p_site_limit then return 'site_limit'; end if;

  insert into public.reno_evidence_objects (
    path, owner_id, request_id, bytes, declared_bytes, content_type, state, token_expires_at, cleanup_after
  ) values (
    p_path, p_owner_id, p_request_id, 5242880, p_declared_bytes, p_content_type, 'reserved',
    now() + interval '2 hours 10 minutes', now() + interval '2 hours 10 minutes'
  );
  return 'allowed';
end;
$$;

create function public.reno_complete_evidence(p_owner_id text, p_request_id text, p_path text, p_bytes bigint)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(84350913);
  if not public.reno_owned_media_path(p_owner_id, p_request_id, p_path) or p_bytes is null
    or not exists (
      select 1 from public.reno_requests r
      join public.reno_properties p on p.owner_id = r.owner_id and p.id = r.data->>'property_id' and p.deleted_at is null
      where r.owner_id = p_owner_id and r.id = p_request_id and r.deleted_at is null and r.data->>'status' = 'draft'
    ) then
    return false;
  end if;

  update public.reno_evidence_objects
  set bytes = p_bytes, state = 'ready'
  where owner_id = p_owner_id and request_id = p_request_id and path = p_path
    and state in ('reserved', 'ready') and declared_bytes = p_bytes and token_expires_at > now();
  return found;
end;
$$;

create function public.reno_cancel_evidence(p_owner_id text, p_request_id text, p_paths text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(84350913);
  update public.reno_evidence_objects e set state = 'cancelled'
  where e.owner_id = p_owner_id and e.request_id = p_request_id and e.path = any(p_paths)
    and e.state in ('reserved', 'ready') and not exists (
      select 1 from public.reno_requests r
      where r.owner_id = p_owner_id and r.id = p_request_id and r.deleted_at is null
      and public.reno_data_has_media(r.data, 'photos', e.path)
    );
end;
$$;

-- The service removes objects through Storage, not by deleting storage.objects rows.
-- An outstanding signed upload can be replayed after deleting the object, so never
-- remove its bytes or its reservation before the token expiry plus grace.
create function public.reno_claim_evidence_cleanup(p_before timestamptz, p_limit integer)
returns table (path text, owner_id text, request_id text, cleanup_attempts integer)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_before is null or p_before >= now() or p_limit is null or p_limit not between 1 and 200 then
    raise exception 'Invalid cleanup request';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(84350913);
  perform public.reno_inventory_evidence(p_limit);

  with expired as (
    select r.owner_id, r.id from public.reno_requests r
    where r.deleted_at is null and r.updated_at < p_before
    order by r.updated_at limit p_limit
  )
  update public.reno_requests r set deleted_at = now(), updated_at = now(), revision = r.revision + 1,
    mutation_id = null, data = jsonb_build_object('id', r.id)
  from expired x where r.owner_id = x.owner_id and r.id = x.id and r.deleted_at is null and r.updated_at < p_before;

  with expired as (
    select p.owner_id, p.id from public.reno_properties p
    where p.deleted_at is null and p.updated_at < p_before
    and not exists (
      select 1 from public.reno_requests r
      where r.owner_id = p.owner_id and r.data->>'property_id' = p.id and r.deleted_at is null
    )
    order by p.updated_at limit p_limit
  )
  update public.reno_properties p set deleted_at = now(), updated_at = now(), revision = p.revision + 1,
    mutation_id = null, data = jsonb_build_object('id', p.id)
  from expired x where p.owner_id = x.owner_id and p.id = x.id and p.deleted_at is null and p.updated_at < p_before;

  if pg_catalog.to_regclass('public.reno_repair_operations') is not null then
    with expired as (
      select o.id from public.reno_repair_operations o
      join public.reno_requests r on r.owner_id = o.owner_id and r.id = o.request_id
      where r.deleted_at is not null and (o.state <> 'pending' or o.expires_at <= now())
      order by o.id limit p_limit
    )
    delete from public.reno_repair_operations o using expired x where o.id = x.id;
  end if;

  return query
  with stale as (
    select e.path from public.reno_evidence_objects e
    where e.cleanup_after <= now() and (e.token_expires_at is null or e.token_expires_at <= now())
    and (
      e.state in ('deleting', 'cancelled', 'reserved')
      or not exists (
        select 1 from public.reno_requests r where r.owner_id = e.owner_id and r.id = e.request_id
          and r.deleted_at is null
          and (public.reno_data_has_media(r.data, 'photos', e.path) or public.reno_data_has_media(r.data, 'videos', e.path))
      )
    )
    order by e.cleanup_after, e.path limit p_limit
  )
  update public.reno_evidence_objects e
  set state = 'deleting', cleanup_after = now() + interval '5 minutes', cleanup_attempts = e.cleanup_attempts + 1
  from stale where e.path = stale.path
  returning e.path, e.owner_id, e.request_id, e.cleanup_attempts;
end;
$$;

revoke all on function public.reno_inventory_evidence(integer) from public, anon, authenticated;
revoke all on function public.reno_resolve_account(text, text, text) from public, anon, authenticated;
revoke all on function public.reno_owned_media_path(text, text, text) from public, anon, authenticated;
revoke all on function public.reno_data_has_media(jsonb, text, text) from public, anon, authenticated;
revoke all on function public.reno_normalize_legacy_evidence(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.reno_evidence_paths_allowed(text, text, jsonb) from public, anon, authenticated;
revoke all on function public.reno_reserve_evidence(text, text, text, text, bigint, bigint, bigint) from public, anon, authenticated;
revoke all on function public.reno_complete_evidence(text, text, text, bigint) from public, anon, authenticated;
revoke all on function public.reno_cancel_evidence(text, text, text[]) from public, anon, authenticated;
revoke all on function public.reno_claim_evidence_cleanup(timestamptz, integer) from public, anon, authenticated;
grant execute on function public.reno_resolve_account(text, text, text) to service_role;
grant execute on function public.reno_owned_media_path(text, text, text) to service_role;
grant execute on function public.reno_data_has_media(jsonb, text, text) to service_role;
grant execute on function public.reno_evidence_paths_allowed(text, text, jsonb) to service_role;
grant execute on function public.reno_reserve_evidence(text, text, text, text, bigint, bigint, bigint) to service_role;
grant execute on function public.reno_complete_evidence(text, text, text, bigint) to service_role;
grant execute on function public.reno_cancel_evidence(text, text, text[]) to service_role;
grant execute on function public.reno_claim_evidence_cleanup(timestamptz, integer) to service_role;
