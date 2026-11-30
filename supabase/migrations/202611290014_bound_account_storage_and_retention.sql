-- Keep the existing CAS and tombstone semantics while bounding each account's growth.
create function public.reno_enforce_account_record_capacity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_active_limit integer;
  v_retained_limit integer;
  v_active integer;
  v_retained integer;
begin
  -- Use the same lock order as record mutations and the evidence inventory.
  perform pg_catalog.pg_advisory_xact_lock(84350913);
  if tg_table_name = 'reno_properties' then
    v_active_limit := 25;
    v_retained_limit := 500;
    select count(*) filter (where deleted_at is null), count(*) into v_active, v_retained
      from public.reno_properties where owner_id = new.owner_id;
  else
    v_active_limit := 100;
    v_retained_limit := 2000;
    select count(*) filter (where deleted_at is null), count(*) into v_active, v_retained
      from public.reno_requests where owner_id = new.owner_id;
  end if;
  if v_retained >= v_retained_limit then
    raise exception 'RenoAI account retained record limit' using errcode = 'RA001';
  end if;
  if new.deleted_at is null and v_active >= v_active_limit then
    raise exception 'RenoAI account active record limit' using errcode = 'RA002';
  end if;
  return new;
end;
$$;

revoke all on function public.reno_enforce_account_record_capacity() from public, anon, authenticated;
create trigger reno_properties_capacity before insert on public.reno_properties
  for each row execute function public.reno_enforce_account_record_capacity();
create trigger reno_requests_capacity before insert on public.reno_requests
  for each row execute function public.reno_enforce_account_record_capacity();

create table public.reno_account_data_windows (
  owner_id text primary key,
  expires_at timestamptz not null,
  requests integer not null check (requests > 0)
);
create index reno_account_data_windows_expiry_idx on public.reno_account_data_windows (expires_at);
alter table public.reno_account_data_windows enable row level security;
revoke all on table public.reno_account_data_windows from public, anon, authenticated;

create function public.reno_take_account_data_slot(p_owner_id text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  insert into public.reno_account_data_windows as w (owner_id, expires_at, requests)
  values (p_owner_id, v_now + interval '1 minute', 1)
  on conflict (owner_id) do update
  set expires_at = case when w.expires_at <= v_now then excluded.expires_at else w.expires_at end,
      requests = case when w.expires_at <= v_now then 1 else w.requests + 1 end
  where w.expires_at <= v_now or w.requests < 90;
  return found;
end;
$$;

create function public.reno_prune_account_data_windows(p_limit integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_removed integer;
begin
  if p_limit is null or p_limit not between 1 and 200 then
    raise exception 'Invalid account data cleanup batch size';
  end if;
  with expired as (
    select owner_id from public.reno_account_data_windows
    where expires_at <= pg_catalog.clock_timestamp()
    order by expires_at limit p_limit for update skip locked
  )
  delete from public.reno_account_data_windows w using expired e where w.owner_id = e.owner_id;
  get diagnostics v_removed = row_count;
  return v_removed;
end;
$$;

create index reno_requests_retention_idx on public.reno_requests (updated_at, owner_id, id)
  where deleted_at is null;

-- Returns progress even when the batch expires only text records or operation payloads.
create function public.reno_claim_evidence_cleanup_batch(p_before timestamptz, p_limit integer)
returns table (entries jsonb, expired_repairs integer, removed_operations integer, more_work boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inventory_remaining boolean;
begin
  if p_before is null or p_before >= now() or p_limit is null or p_limit not between 1 and 200 then
    raise exception 'Invalid cleanup request';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(84350913);
  perform public.reno_inventory_evidence(p_limit);
  select exists (
    select 1 from storage.objects o where o.bucket_id = 'repair-evidence'
      and not exists (select 1 from public.reno_evidence_objects e where e.path = o.name)
  ) into v_inventory_remaining;

  -- Saved homes can be reused. The inactivity cutoff applies to repairs and their evidence.
  with expired as (
    select r.owner_id, r.id from public.reno_requests r
    where r.deleted_at is null and r.updated_at < p_before
    order by r.updated_at, r.owner_id, r.id limit p_limit for update skip locked
  )
  update public.reno_requests r set deleted_at = now(), updated_at = now(), revision = r.revision + 1,
    mutation_id = null, data = jsonb_build_object('id', r.id)
  from expired x where r.owner_id = x.owner_id and r.id = x.id;
  get diagnostics expired_repairs = row_count;

  with expired as (
    select o.id from public.reno_repair_operations o
    join public.reno_requests r on r.owner_id = o.owner_id and r.id = o.request_id
    where r.deleted_at is not null and (o.state <> 'pending' or o.expires_at <= now())
    order by o.id limit p_limit for update of o skip locked
  )
  delete from public.reno_repair_operations o using expired x where o.id = x.id;
  get diagnostics removed_operations = row_count;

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
  ), claimed as (
    update public.reno_evidence_objects e
    set state = 'deleting', cleanup_after = now() + interval '5 minutes', cleanup_attempts = e.cleanup_attempts + 1
    from stale where e.path = stale.path
    returning e.path, e.owner_id, e.request_id, e.cleanup_attempts
  )
  select coalesce(jsonb_agg(to_jsonb(claimed)), '[]'::jsonb),
    v_inventory_remaining or expired_repairs = p_limit or removed_operations = p_limit or count(*) = p_limit
  into entries, more_work from claimed;
  return next;
end;
$$;

-- Preserve compatibility with callers from before the batched worker.
create or replace function public.reno_claim_evidence_cleanup(p_before timestamptz, p_limit integer)
returns table (path text, owner_id text, request_id text, cleanup_attempts integer)
language sql
security definer
set search_path = ''
as $$
  select entry.path, entry.owner_id, entry.request_id, entry.cleanup_attempts
  from public.reno_claim_evidence_cleanup_batch(p_before, p_limit) batch
  cross join lateral jsonb_to_recordset(batch.entries)
    as entry(path text, owner_id text, request_id text, cleanup_attempts integer);
$$;

-- Called after Storage's remove API succeeds. Confirm that each object is absent
-- and the current claim still matches before releasing its reservation.
create function public.reno_finish_evidence_cleanup(p_entries jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_removed integer;
begin
  if jsonb_typeof(p_entries) is distinct from 'array' or jsonb_array_length(p_entries) not between 1 and 200 then
    raise exception 'Invalid evidence cleanup entries';
  end if;
  delete from public.reno_evidence_objects e
  using jsonb_to_recordset(p_entries) as entry(path text, owner_id text, request_id text, cleanup_attempts integer)
  where e.path = entry.path and e.owner_id = entry.owner_id and e.request_id = entry.request_id
    and e.state = 'deleting' and e.cleanup_attempts = entry.cleanup_attempts
    and not exists (select 1 from storage.objects o where o.bucket_id = 'repair-evidence' and o.name = e.path);
  get diagnostics v_removed = row_count;
  return v_removed;
end;
$$;

revoke all on function public.reno_take_account_data_slot(text), public.reno_prune_account_data_windows(integer),
  public.reno_claim_evidence_cleanup_batch(timestamptz, integer), public.reno_finish_evidence_cleanup(jsonb)
  from public, anon, authenticated;
grant execute on function public.reno_take_account_data_slot(text), public.reno_prune_account_data_windows(integer),
  public.reno_claim_evidence_cleanup_batch(timestamptz, integer), public.reno_finish_evidence_cleanup(jsonb)
  to service_role;
