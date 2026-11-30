-- Count authorized upload starts and estimated bytes exposed by new read links.
-- Existing signed URLs can still be reused at Storage independently of these counts.
create table public.reno_evidence_daily_usage (
  usage_day date not null,
  subject text not null,
  uploads integer not null default 0,
  read_links integer not null default 0,
  source_bytes bigint not null default 0,
  primary key (usage_day, subject)
);
alter table public.reno_evidence_daily_usage enable row level security;
revoke all on table public.reno_evidence_daily_usage from public, anon, authenticated;

-- Zero bytes represents an upload start. Reads always reserve positive source bytes.
create function public.reno_take_evidence_daily_budget(p_owner_id text, p_source_bytes bigint)
returns text
language plpgsql
set search_path = ''
as $$
declare
  v_day date := (pg_catalog.clock_timestamp() at time zone 'UTC')::date;
  v_site public.reno_evidence_daily_usage%rowtype;
  v_account public.reno_evidence_daily_usage%rowtype;
  v_uploads integer := case when p_source_bytes = 0 then 1 else 0 end;
  v_links integer := 1 - v_uploads;
begin
  if p_owner_id is null or p_owner_id !~ '^[0-9a-f]{64}$' or p_source_bytes is null or p_source_bytes < 0 then
    raise exception 'Invalid evidence usage reservation';
  end if;

  -- All issuances lock the UTC-day site row before any account row.
  insert into public.reno_evidence_daily_usage (usage_day, subject) values (v_day, '')
    on conflict do nothing;
  select * into strict v_site from public.reno_evidence_daily_usage where usage_day = v_day and subject = '' for update;
  if (v_uploads = 1 and v_site.uploads >= 200)
    or (v_links = 1 and (v_site.read_links >= 1000 or p_source_bytes > 1000000000 - v_site.source_bytes)) then
    return 'daily_site_limit';
  end if;

  insert into public.reno_evidence_daily_usage (usage_day, subject) values (v_day, p_owner_id)
    on conflict do nothing;
  select * into strict v_account from public.reno_evidence_daily_usage
    where usage_day = v_day and subject = p_owner_id for update;
  if (v_uploads = 1 and v_account.uploads >= 20)
    or (v_links = 1 and (v_account.read_links >= 100 or p_source_bytes > 100000000 - v_account.source_bytes)) then
    return 'daily_account_limit';
  end if;

  update public.reno_evidence_daily_usage set
    uploads = uploads + v_uploads, read_links = read_links + v_links, source_bytes = source_bytes + p_source_bytes
    where usage_day = v_day and subject in ('', p_owner_id);
  return 'allowed';
end;
$$;
revoke all on function public.reno_take_evidence_daily_budget(text, bigint) from public, anon, authenticated;

create or replace function public.reno_reserve_evidence(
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
  v_daily_status text;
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

  v_daily_status := public.reno_take_evidence_daily_budget(p_owner_id, 0);
  if v_daily_status <> 'allowed' then return v_daily_status; end if;

  insert into public.reno_evidence_objects (
    path, owner_id, request_id, bytes, declared_bytes, content_type, state, token_expires_at, cleanup_after
  ) values (
    p_path, p_owner_id, p_request_id, 5242880, p_declared_bytes, p_content_type, 'reserved',
    now() + interval '2 hours 10 minutes', now() + interval '2 hours 10 minutes'
  );
  return 'allowed';
end;
$$;

create or replace function public.reno_reserve_media_link(
  p_owner_id text, p_request_id text, p_path text, p_per_minute_limit integer
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_source_bytes bigint;
begin
  if coalesce(p_per_minute_limit, 0) < 1 or p_per_minute_limit > 10000 then
    raise exception 'Invalid media signing rate limit';
  end if;
  if not public.reno_owned_media_path(p_owner_id, p_request_id, p_path)
    or not exists (
      select 1 from public.reno_requests r
      where r.owner_id = p_owner_id and r.id = p_request_id and r.deleted_at is null
      and (public.reno_data_has_media(r.data, 'photos', p_path) or public.reno_data_has_media(r.data, 'videos', p_path))
    ) then
    return 'not_found';
  end if;

  insert into public.reno_media_link_windows as w (owner_id, expires_at, requests)
  values (p_owner_id, v_now + interval '1 minute', 1)
  on conflict (owner_id) do update
  set expires_at = case when w.expires_at <= v_now then excluded.expires_at else w.expires_at end,
      requests = case when w.expires_at <= v_now then 1 else w.requests + 1 end
  where w.expires_at <= v_now or w.requests < p_per_minute_limit;
  if not found then return 'rate_limit'; end if;
  -- Legacy objects may predate the inventory. Charge the former bucket limit
  -- conservatively in that case; link creation still requires Storage to find it.
  select e.bytes into v_source_bytes from public.reno_evidence_objects e
    where e.owner_id = p_owner_id and e.request_id = p_request_id and e.path = p_path;
  return public.reno_take_evidence_daily_budget(p_owner_id, coalesce(v_source_bytes, 26214400));
end;
$$;

create or replace function public.reno_prune_media_link_windows(p_limit integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_removed integer;
  v_removed_daily integer;
begin
  if p_limit is null or p_limit not between 1 and 200 then
    raise exception 'Invalid media cleanup batch size';
  end if;
  with expired as (
    select owner_id from public.reno_media_link_windows
    where expires_at <= pg_catalog.clock_timestamp()
    order by expires_at limit p_limit for update skip locked
  )
  delete from public.reno_media_link_windows w using expired e where w.owner_id = e.owner_id;
  get diagnostics v_removed = row_count;
  with expired as (
    select usage_day, subject from public.reno_evidence_daily_usage
    where usage_day < (pg_catalog.clock_timestamp() at time zone 'UTC')::date - 7
    order by usage_day, subject limit p_limit for update skip locked
  )
  delete from public.reno_evidence_daily_usage d using expired e
    where d.usage_day = e.usage_day and d.subject = e.subject;
  get diagnostics v_removed_daily = row_count;
  return greatest(v_removed, v_removed_daily);
end;
$$;

-- Check the live repair and claim an attempt in one database round trip.
create function public.reno_claim_evidence_verification(p_owner_id text, p_request_id text, p_path text)
returns table (status text, content_type text, declared_bytes bigint)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_data jsonb;
  v_evidence public.reno_evidence_objects%rowtype;
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  if not public.reno_owned_media_path(p_owner_id, p_request_id, p_path) then
    return query select 'not_found'::text, null::text, null::bigint;
    return;
  end if;
  select r.data into v_data from public.reno_requests r
    where r.owner_id = p_owner_id and r.id = p_request_id and r.deleted_at is null;
  if not found then
    return query select 'not_found'::text, null::text, null::bigint;
    return;
  end if;
  if public.reno_data_has_media(v_data, 'photos', p_path) then
    return query select 'ready'::text, null::text, null::bigint;
    return;
  end if;
  if v_data->>'status' is distinct from 'draft' then
    return query select 'not_found'::text, null::text, null::bigint;
    return;
  end if;

  select * into v_evidence from public.reno_evidence_objects e
    where e.owner_id = p_owner_id and e.request_id = p_request_id and e.path = p_path for update;
  if not found or v_evidence.state not in ('reserved', 'ready')
    or v_evidence.token_expires_at is null or v_evidence.token_expires_at <= v_now then
    return query select 'not_found'::text, null::text, null::bigint;
    return;
  end if;
  if v_evidence.state = 'ready' then
    return query select 'ready'::text, null::text, null::bigint;
    return;
  end if;
  if v_evidence.verification_attempts >= 3 or v_evidence.verify_after > v_now then
    return query select 'rate_limit'::text, null::text, null::bigint;
    return;
  end if;

  update public.reno_evidence_objects e
    set verification_attempts = e.verification_attempts + 1, verify_after = v_now + interval '30 seconds'
    where e.owner_id = p_owner_id and e.request_id = p_request_id and e.path = p_path;
  return query select 'allowed'::text, v_evidence.content_type, v_evidence.declared_bytes;
end;
$$;
revoke all on function public.reno_claim_evidence_verification(text, text, text) from public, anon, authenticated;
grant execute on function public.reno_claim_evidence_verification(text, text, text) to service_role;
