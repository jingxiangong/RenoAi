-- Reservation, local dispatch authorization and the observed provider response are distinct.
-- Historic reservations are left unmodified when their dispatch/response cannot be reconstructed.
alter table public.reno_qwen_calls
  add column dispatch_started_at timestamptz,
  add column provider_http_status integer,
  add column provider_output_valid boolean,
  add column provider_usage jsonb;

alter table public.reno_repair_operations
  add column qwen_call_id bigint unique references public.reno_qwen_calls(id);

create table public.reno_ai_status_windows (
  account_id text primary key,
  hits timestamptz[] not null check (cardinality(hits) between 1 and 120),
  expires_at timestamptz not null
);
alter table public.reno_ai_status_windows enable row level security;
revoke all on table public.reno_ai_status_windows from public, anon, authenticated;
create index reno_ai_status_windows_expiry_idx on public.reno_ai_status_windows (expires_at);

create function public.reno_take_ai_status_slot(p_account_id text, p_limit integer)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_now timestamptz;
  v_hits timestamptz[];
begin
  -- A row lock serializes each account only. A cleanup race may remove the old row
  -- between the attempted insertion and lock, in which case retry the insertion.
  loop
    v_now := clock_timestamp();
    insert into public.reno_ai_status_windows (account_id, hits, expires_at)
      values (p_account_id, array[v_now], v_now + interval '1 minute')
      on conflict (account_id) do nothing;
    if found then return true; end if;

    select hits into v_hits from public.reno_ai_status_windows
      where account_id = p_account_id for update;
    exit when found;
  end loop;

  v_now := clock_timestamp();
  v_hits := array(select hit from unnest(v_hits) hit where hit > v_now - interval '1 minute');
  if cardinality(v_hits) >= p_limit then return false; end if;

  update public.reno_ai_status_windows set hits = array_append(v_hits, v_now), expires_at = v_now + interval '1 minute'
    where account_id = p_account_id;
  return true;
end;
$$;

create function public.reno_prune_ai_status_windows(p_limit integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_removed integer;
begin
  if coalesce(p_limit, 0) not between 1 and 200 then raise exception 'Invalid cleanup limit'; end if;
  with expired as (
    select account_id from public.reno_ai_status_windows where expires_at <= clock_timestamp()
      order by expires_at limit p_limit for update skip locked
  )
  delete from public.reno_ai_status_windows w using expired x where w.account_id = x.account_id;
  get diagnostics v_removed = row_count;
  return v_removed;
end;
$$;

drop function public.reno_claim_repair_operation(text, text, integer, text, text, text, boolean, text, boolean, integer, integer, integer, integer, integer);
drop function public.reno_finish_repair_operation(text, text, integer, text, text, jsonb, text, integer, text, jsonb);

create or replace function public.reno_claim_repair_operation(
  p_owner_id text,
  p_request_id text,
  p_revision integer,
  p_stage text,
  p_account_id text,
  p_source text,
  p_uses_model boolean,
  p_fingerprint text,
  p_start_allowed boolean,
  p_account_daily_limit integer,
  p_site_daily_limit integer,
  p_account_concurrent_limit integer,
  p_account_per_minute_limit integer,
  p_beta_call_limit integer,
  p_status_limit integer default 30,
  p_status_only boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request public.reno_requests%rowtype;
  v_operation public.reno_repair_operations%rowtype;
  v_started_at timestamptz;
  v_day date;
  v_request_calls bigint;
  v_clarification_calls bigint;
  v_site_calls bigint;
  v_account_calls bigint;
  v_qwen_call_id bigint;
  v_has_operation boolean;
  v_has_request boolean;
  v_not_dispatched boolean;
begin
  if coalesce(p_owner_id, '') = '' or coalesce(p_account_id, '') = ''
    or coalesce(p_request_id, '') = '' or coalesce(p_revision, 0) < 1
    or coalesce(p_stage, '') not in ('extract', 'clarify', 'repair')
    or coalesce(p_source, '') not in ('demo', 'live') or p_uses_model is null
    or (p_uses_model and p_source <> 'live')
    or p_fingerprint is null or length(p_fingerprint) > 64
    or coalesce(p_account_daily_limit, 0) < 1 or coalesce(p_site_daily_limit, 0) < 1
    or coalesce(p_account_concurrent_limit, 0) < 1 or coalesce(p_account_per_minute_limit, 0) < 1
    or coalesce(p_beta_call_limit, 0) < 1
    or coalesce(p_status_limit, 0) not between 1 and 120 or p_status_only is null then
    raise exception 'Invalid operation reservation';
  end if;

  select * into v_request from public.reno_requests
    where owner_id = p_owner_id and id = p_request_id and deleted_at is null for update;
  v_has_request := found;

  select * into v_operation from public.reno_repair_operations
    where owner_id = p_owner_id and request_id = p_request_id and revision = p_revision and stage = p_stage;
  v_has_operation := found;

  if (p_status_only or v_has_operation) and not public.reno_take_ai_status_slot(p_account_id, p_status_limit) then
    return jsonb_build_object('state', 'status_frequency_limit');
  end if;
  if not v_has_request or not exists (
    select 1 from public.reno_properties where owner_id = p_owner_id
      and id = v_request.data ->> 'property_id' and deleted_at is null
  ) or (p_status_only and not v_has_operation) then
    return jsonb_build_object('state', 'not_found');
  end if;

  if v_has_operation then
    if v_operation.fingerprint <> p_fingerprint then
      return jsonb_build_object('state', 'conflict');
    end if;
    if v_operation.state = 'complete' and v_operation.result_revision = v_request.revision then
      return jsonb_build_object('state', 'complete',
        'request', v_request.data || jsonb_build_object('revision', v_request.revision));
    end if;
    if v_request.revision <> p_revision then
      return jsonb_build_object('state', 'stale');
    end if;
    if v_operation.state = 'pending' and v_operation.expires_at <= clock_timestamp() then
      v_not_dispatched := not v_operation.uses_model or exists (
        select 1 from public.reno_qwen_calls where id = v_operation.qwen_call_id and dispatch_started_at is null
      );
      update public.reno_repair_operations
        set state = case when v_not_dispatched then 'failed' else 'unknown' end,
          finished_at = clock_timestamp(), error_category = 'lease_expired',
          error_message = case when v_not_dispatched then 'This analysis stopped before sending a model request.' end
        where owner_id = p_owner_id and request_id = p_request_id and revision = p_revision and stage = p_stage;
      return jsonb_build_object('state', case when v_not_dispatched then 'failed' else 'unknown' end,
        'message', case when v_not_dispatched then 'This analysis stopped before sending a model request.' end);
    end if;
    return jsonb_build_object('state', v_operation.state,
      'status', v_operation.error_status, 'message', v_operation.error_message);
  end if;

  if v_request.revision <> p_revision
    or v_request.data ? 'project'
    or (v_request.data ? 'analysis_source' and v_request.data ->> 'analysis_source' <> p_source)
    or (p_stage = 'extract' and (v_request.data ? 'analysis'
      or v_request.data ->> 'status' is distinct from 'analysing'
      or coalesce(v_request.data ->> 'analysis_stage', 'extract') <> 'extract'))
    or (p_stage = 'clarify' and (not (v_request.data ? 'analysis') or v_request.data ? 'confirmation'
      or coalesce(v_request.data ->> 'analysis_stage',
        case when v_request.data ->> 'status' = 'collecting_info' then 'clarify' else 'review' end) <> 'clarify'))
    or (p_stage = 'repair' and (not (v_request.data ? 'analysis')
      or coalesce(v_request.data ->> 'analysis_stage', '') <> 'final'
      or coalesce(v_request.data #>> '{confirmation,confirmed}', '') <> 'true'
      or coalesce(v_request.data #>> '{confirmation,brief_version}', '') <> coalesce(v_request.data ->> 'brief_version', '1'))) then
    return jsonb_build_object('state', 'stale');
  end if;

  if p_start_allowed is distinct from true then
    return jsonb_build_object('state', 'unavailable');
  end if;

  if p_uses_model then
    -- The old lock number also makes inspection of the historical ledger consistent during upgrades.
    perform pg_catalog.pg_advisory_xact_lock(84350912);
    v_started_at := clock_timestamp();
    v_day := (v_started_at at time zone 'UTC')::date;

    select count(*), count(*) filter (where stage = 'clarify')
      into v_request_calls, v_clarification_calls
      from public.reno_qwen_calls where account_id = p_account_id and request_id = p_request_id;
    if p_stage = 'clarify' and v_clarification_calls >= 1 then
      return jsonb_build_object('state', 'clarification_limit');
    end if;
    if v_request_calls >= 3 or (p_stage <> 'repair' and v_request_calls >= 2) then
      return jsonb_build_object('state', 'request_limit');
    end if;

    select count(*), count(*) filter (where account_id = p_account_id)
      into v_site_calls, v_account_calls from public.reno_qwen_calls where usage_day = v_day;
    if v_account_calls >= p_account_daily_limit then
      return jsonb_build_object('state', 'account_limit');
    end if;
    if v_site_calls >= p_site_daily_limit then
      return jsonb_build_object('state', 'site_limit');
    end if;
    if (select count(*) from public.reno_qwen_calls) >= p_beta_call_limit then
      return jsonb_build_object('state', 'beta_limit');
    end if;
    if (select count(*) from public.reno_repair_operations where account_id = p_account_id
      and uses_model and state = 'pending' and expires_at > v_started_at) >= p_account_concurrent_limit then
      return jsonb_build_object('state', 'concurrent_limit');
    end if;
    if (select count(*) from public.reno_qwen_calls where account_id = p_account_id
      and created_at > v_started_at - interval '1 minute') >= p_account_per_minute_limit then
      return jsonb_build_object('state', 'frequency_limit');
    end if;
    insert into public.reno_qwen_calls (usage_day, account_id, request_id, stage, created_at)
      values (v_day, p_account_id, p_request_id, p_stage, v_started_at)
      returning id into v_qwen_call_id;
  else
    v_started_at := clock_timestamp();
  end if;

  insert into public.reno_repair_operations (owner_id, request_id, revision, stage, account_id,
    source, uses_model, fingerprint, started_at, expires_at, qwen_call_id)
    values (p_owner_id, p_request_id, p_revision, p_stage, p_account_id, p_source, p_uses_model, p_fingerprint,
      v_started_at, v_started_at + interval '55 seconds', v_qwen_call_id);
  return jsonb_build_object('state', 'claimed');
end;
$$;

create or replace function public.reno_finish_repair_operation(
  p_owner_id text,
  p_request_id text,
  p_revision integer,
  p_stage text,
  p_outcome text,
  p_data jsonb,
  p_error_category text,
  p_error_status integer,
  p_error_message text,
  p_usage jsonb,
  p_provider_http_status integer default null,
  p_provider_output_valid boolean default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request public.reno_requests%rowtype;
  v_operation public.reno_repair_operations%rowtype;
begin
  if coalesce(p_outcome, '') not in ('complete', 'unknown', 'failed') then
    raise exception 'Invalid operation outcome';
  end if;
  -- Use the same request-first lock order as claim and the generic record mutations.
  select * into v_request from public.reno_requests where owner_id = p_owner_id and id = p_request_id for update;
  select * into v_operation from public.reno_repair_operations
    where owner_id = p_owner_id and request_id = p_request_id and revision = p_revision and stage = p_stage;
  if not found then
    return jsonb_build_object('state', 'stale');
  end if;
  -- Preserve actual provider observations even when a late application result cannot be saved.
  if p_provider_http_status between 100 and 599 then
    update public.reno_qwen_calls set
      provider_http_status = p_provider_http_status, provider_output_valid = p_provider_output_valid,
      provider_usage = p_usage
    where id = v_operation.qwen_call_id and dispatch_started_at is not null
      and provider_http_status is null;
  end if;
  if v_operation.state <> 'pending' then
    if v_operation.state = 'complete' and v_request.deleted_at is null and v_request.revision = v_operation.result_revision then
      return jsonb_build_object('state', 'complete',
        'request', v_request.data || jsonb_build_object('revision', v_request.revision));
    end if;
    return jsonb_build_object('state', case when v_operation.state = 'complete' then 'stale' else v_operation.state end);
  end if;

  if v_request.revision is distinct from p_revision or v_request.deleted_at is not null
    or not exists (select 1 from public.reno_properties where owner_id = p_owner_id
      and id = v_request.data ->> 'property_id' and deleted_at is null) then
    p_outcome := 'stale';
    p_error_category := 'changed_record';
    p_error_message := null;
  elsif p_outcome = 'complete' then
    if jsonb_typeof(p_data) is distinct from 'object' then
      raise exception 'Invalid operation result';
    end if;
    update public.reno_requests set data = data || (p_data - 'revision'),
      revision = revision + 1, mutation_id = null, updated_at = clock_timestamp()
      where owner_id = p_owner_id and id = p_request_id and revision = p_revision and deleted_at is null
      returning * into v_request;
  end if;

  update public.reno_repair_operations set
    state = p_outcome, finished_at = clock_timestamp(),
    result_revision = case when p_outcome = 'complete' then v_request.revision end,
    error_category = left(p_error_category, 80), error_status = p_error_status,
    error_message = left(p_error_message, 500), usage = p_usage
    where owner_id = p_owner_id and request_id = p_request_id and revision = p_revision and stage = p_stage;

  if p_outcome = 'complete' then
    return jsonb_build_object('state', 'complete',
      'request', v_request.data || jsonb_build_object('revision', v_request.revision));
  end if;
  return jsonb_build_object('state', p_outcome);
end;
$$;


create function public.reno_begin_qwen_dispatch(
  p_owner_id text, p_request_id text, p_revision integer, p_stage text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Identical request-first lock order to claim/finish. An edit or deletion committed
  -- before this checkpoint stops dispatch. An already-sent provider call can still settle.
  perform 1 from public.reno_requests r
    where r.owner_id = p_owner_id and r.id = p_request_id and r.revision = p_revision and r.deleted_at is null
    for update;
  if not found then return false; end if;

  update public.reno_qwen_calls c set dispatch_started_at = clock_timestamp()
    from public.reno_repair_operations o
    where o.owner_id = p_owner_id and o.request_id = p_request_id and o.revision = p_revision and o.stage = p_stage
      and o.uses_model and o.qwen_call_id = c.id and o.state = 'pending'
      and o.expires_at > clock_timestamp() and c.dispatch_started_at is null;
  return found;
end;
$$;

revoke all on function public.reno_take_ai_status_slot(text, integer) from public, anon, authenticated, service_role;
revoke all on function public.reno_prune_ai_status_windows(integer),
  public.reno_claim_repair_operation(text, text, integer, text, text, text, boolean, text, boolean, integer, integer, integer, integer, integer, integer, boolean),
  public.reno_finish_repair_operation(text, text, integer, text, text, jsonb, text, integer, text, jsonb, integer, boolean),
  public.reno_begin_qwen_dispatch(text, text, integer, text) from public, anon, authenticated;
grant execute on function public.reno_prune_ai_status_windows(integer),
  public.reno_claim_repair_operation(text, text, integer, text, text, text, boolean, text, boolean, integer, integer, integer, integer, integer, integer, boolean),
  public.reno_finish_repair_operation(text, text, integer, text, text, jsonb, text, integer, text, jsonb, integer, boolean),
  public.reno_begin_qwen_dispatch(text, text, integer, text) to service_role;
