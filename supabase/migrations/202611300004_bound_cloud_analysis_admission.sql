create table public.reno_ai_admission_windows (
  scope text primary key,
  minute_start timestamptz not null,
  day_start date not null,
  minute_hits integer not null check (minute_hits > 0),
  day_hits integer not null check (day_hits > 0)
);
create index reno_ai_admission_windows_day_idx on public.reno_ai_admission_windows (day_start);
alter table public.reno_ai_admission_windows enable row level security;
revoke all on table public.reno_ai_admission_windows from public, anon, authenticated, service_role;

create function public.reno_take_ai_admission_bucket(p_scope text, p_minute timestamptz, p_day date, p_minute_limit integer, p_day_limit integer)
returns boolean
language plpgsql
set search_path = ''
as $$
begin
  insert into public.reno_ai_admission_windows as w (scope, minute_start, day_start, minute_hits, day_hits)
  values (p_scope, p_minute, p_day, 1, 1)
  on conflict (scope) do update
    set minute_start = greatest(w.minute_start, excluded.minute_start),
        day_start = greatest(w.day_start, excluded.day_start),
        minute_hits = case when w.minute_start < excluded.minute_start then 1 else w.minute_hits + 1 end,
        day_hits = case when w.day_start < excluded.day_start then 1 else w.day_hits + 1 end
    where (w.minute_start < excluded.minute_start or w.minute_hits < p_minute_limit)
      and (w.day_start < excluded.day_start or w.day_hits < p_day_limit);
  return found;
end;
$$;

create function public.reno_resolve_account_for_analysis(p_account_id text, p_legacy_owner_id text, p_legacy_quota_id text)
returns table (owner_id text, quota_id text)
language plpgsql
security definer
set search_path = ''
set lock_timeout = '1s'
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_minute timestamptz := date_trunc('minute', v_now);
  v_day date := (v_now at time zone 'UTC')::date;
  v_partition integer;
begin
  if p_account_id is null or p_account_id !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid account identity';
  end if;
  begin
    if not public.reno_take_ai_admission_bucket('account:' || p_account_id, v_minute, v_day, 24, 64) then
      return query select null::text, null::text;
      return;
    end if;

    -- Eight independent rows bound aggregate work without sending every account through a single lock.
    v_partition := get_byte(decode(p_account_id, 'hex'), 0) % 8;
    if not public.reno_take_ai_admission_bucket('site:' || v_partition, v_minute, v_day, 24, 256) then
      -- Roll back the account counter on site refusal so rejected new accounts leave no rows.
      raise sqlstate 'RA004';
    end if;
  exception when sqlstate 'RA004' then
    return query select null::text, null::text;
    return;
  end;
  return query select a.owner_id, a.quota_id from public.reno_resolve_account(p_account_id, p_legacy_owner_id, p_legacy_quota_id) a;
end;
$$;

create or replace function public.reno_prune_ai_status_windows(p_limit integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status_removed integer;
  v_admission_removed integer;
begin
  if coalesce(p_limit, 0) not between 1 and 200 then raise exception 'Invalid cleanup limit'; end if;
  with expired as (
    select account_id from public.reno_ai_status_windows where expires_at <= clock_timestamp()
      order by expires_at limit p_limit for update skip locked
  )
  delete from public.reno_ai_status_windows w using expired x where w.account_id = x.account_id;
  get diagnostics v_status_removed = row_count;

  with expired as (
    select scope from public.reno_ai_admission_windows where day_start < (clock_timestamp() at time zone 'UTC')::date
      order by day_start limit p_limit for update skip locked
  )
  delete from public.reno_ai_admission_windows w using expired x where w.scope = x.scope;
  get diagnostics v_admission_removed = row_count;
  -- The worker starts another batch when either table requires another bounded scan.
  return greatest(v_status_removed, v_admission_removed);
end;
$$;

create or replace function public.reno_begin_qwen_dispatch(
  p_owner_id text, p_request_id text, p_revision integer, p_stage text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_operation_id bigint;
  v_call_id bigint;
  v_now timestamptz;
begin
  perform 1 from public.reno_requests r
    where r.owner_id = p_owner_id and r.id = p_request_id and r.revision = p_revision and r.deleted_at is null
    for update;
  if not found then return false; end if;

  v_now := clock_timestamp();
  select o.id, o.qwen_call_id into v_operation_id, v_call_id from public.reno_repair_operations o
    where o.owner_id = p_owner_id and o.request_id = p_request_id and o.revision = p_revision and o.stage = p_stage
      and o.uses_model and o.state = 'pending' and o.expires_at > v_now;
  if not found then return false; end if;

  update public.reno_qwen_calls set dispatch_started_at = v_now where id = v_call_id and dispatch_started_at is null;
  if not found then return false; end if;
  -- Keep an admitted provider request pending throughout its 30-second deadline and the final write.
  update public.reno_repair_operations set expires_at = greatest(expires_at, v_now + interval '37 seconds')
    where id = v_operation_id;
  return true;
end;
$$;

revoke all on function public.reno_take_ai_admission_bucket(text, timestamptz, date, integer, integer)
  from public, anon, authenticated, service_role;
revoke all on function public.reno_resolve_account_for_analysis(text, text, text) from public, anon, authenticated;
grant execute on function public.reno_resolve_account_for_analysis(text, text, text) to service_role;
