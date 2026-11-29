-- The legacy ledger is retained across the migration and expired repair cleanup.
alter table public.reno_qwen_calls add column if not exists created_at timestamptz;
create index if not exists reno_qwen_calls_recent_idx
  on public.reno_qwen_calls (account_id, created_at desc);
-- New app instances use the claim RPC below. Revoke the older writer after migration.
revoke execute on function public.reno_reserve_qwen_call(text, text, text, integer, integer) from service_role;

create table if not exists public.reno_repair_operations (
  id bigint generated always as identity primary key,
  owner_id text not null,
  request_id text not null,
  revision integer not null,
  stage text not null check (stage in ('extract', 'clarify', 'repair')),
  account_id text not null,
  source text not null check (source in ('demo', 'live')),
  uses_model boolean not null,
  fingerprint text not null,
  state text not null default 'pending' check (state in ('pending', 'complete', 'failed', 'unknown', 'stale')),
  started_at timestamptz not null,
  expires_at timestamptz not null,
  finished_at timestamptz,
  duration_ms bigint generated always as ((extract(epoch from finished_at - started_at) * 1000)::bigint) stored,
  result_revision integer,
  error_category text,
  error_status integer,
  error_message text,
  usage jsonb,
  unique (owner_id, request_id, revision, stage),
  foreign key (owner_id, request_id) references public.reno_requests(owner_id, id) on delete cascade
);
alter table public.reno_repair_operations enable row level security;
revoke all on table public.reno_repair_operations from public, anon, authenticated;
grant select, delete on table public.reno_repair_operations to service_role;
create index if not exists reno_repair_operations_concurrent_idx
  on public.reno_repair_operations (account_id, expires_at)
  where state = 'pending' and uses_model;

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
  p_beta_call_limit integer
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
begin
  if coalesce(p_owner_id, '') = '' or coalesce(p_account_id, '') = ''
    or coalesce(p_request_id, '') = '' or coalesce(p_revision, 0) < 1
    or coalesce(p_stage, '') not in ('extract', 'clarify', 'repair')
    or coalesce(p_source, '') not in ('demo', 'live') or p_uses_model is null
    or (p_uses_model and p_source <> 'live')
    or p_fingerprint is null or length(p_fingerprint) > 64
    or coalesce(p_account_daily_limit, 0) < 1 or coalesce(p_site_daily_limit, 0) < 1
    or coalesce(p_account_concurrent_limit, 0) < 1 or coalesce(p_account_per_minute_limit, 0) < 1
    or coalesce(p_beta_call_limit, 0) < 1 then
    raise exception 'Invalid operation reservation';
  end if;

  select * into v_request from public.reno_requests
    where owner_id = p_owner_id and id = p_request_id and deleted_at is null for update;
  if not found or not exists (
    select 1 from public.reno_properties where owner_id = p_owner_id
      and id = v_request.data ->> 'property_id' and deleted_at is null
  ) then
    return jsonb_build_object('state', 'not_found');
  end if;

  select * into v_operation from public.reno_repair_operations
    where owner_id = p_owner_id and request_id = p_request_id and revision = p_revision and stage = p_stage;
  if found then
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
      update public.reno_repair_operations set state = 'unknown', finished_at = clock_timestamp(),
        error_category = 'lease_expired'
        where owner_id = p_owner_id and request_id = p_request_id and revision = p_revision and stage = p_stage;
      return jsonb_build_object('state', 'unknown');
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
      values (v_day, p_account_id, p_request_id, p_stage, v_started_at);
  else
    v_started_at := clock_timestamp();
  end if;

  insert into public.reno_repair_operations (owner_id, request_id, revision, stage, account_id,
    source, uses_model, fingerprint, started_at, expires_at)
    values (p_owner_id, p_request_id, p_revision, p_stage, p_account_id, p_source, p_uses_model, p_fingerprint,
      v_started_at, v_started_at + interval '55 seconds');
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
  p_usage jsonb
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

create or replace function public.reno_confirm_repair_brief(p_owner_id text, p_request_id text, p_revision integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request public.reno_requests%rowtype;
  v_stage text;
  v_brief_version integer;
begin
  select * into v_request from public.reno_requests
    where owner_id = p_owner_id and id = p_request_id and deleted_at is null for update;
  if not found or not exists (
    select 1 from public.reno_properties where owner_id = p_owner_id
      and id = v_request.data ->> 'property_id' and deleted_at is null
  ) then
    return jsonb_build_object('state', 'not_found');
  end if;
  v_stage := coalesce(v_request.data ->> 'analysis_stage', 'review');
  v_brief_version := coalesce(v_request.data ->> 'brief_version', '1')::integer;
  if v_stage = 'final' and p_revision in (v_request.revision, v_request.revision - 1)
    and (v_request.data #>> '{confirmation,brief_version}')::integer = v_brief_version then
    return jsonb_build_object('state', 'complete',
      'request', v_request.data || jsonb_build_object('revision', v_request.revision));
  end if;
  if p_revision is distinct from v_request.revision or v_stage not in ('review', 'clarify')
    or not (v_request.data ? 'analysis') or v_request.data ? 'project' then
    return jsonb_build_object('state', 'stale');
  end if;
  update public.reno_requests set data = data || jsonb_build_object(
    'status', 'analysing', 'analysis_stage', 'final', 'brief_version', v_brief_version,
    'confirmation', jsonb_build_object('confirmed', true, 'confirmed_at', to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'brief_version', v_brief_version)
  ), revision = revision + 1, mutation_id = null, updated_at = clock_timestamp()
    where owner_id = p_owner_id and id = p_request_id and revision = p_revision and deleted_at is null
    returning * into v_request;
  return jsonb_build_object('state', 'complete',
    'request', v_request.data || jsonb_build_object('revision', v_request.revision));
end;
$$;

revoke all on function public.reno_claim_repair_operation(text, text, integer, text, text, text, boolean, text, boolean, integer, integer, integer, integer, integer),
  public.reno_finish_repair_operation(text, text, integer, text, text, jsonb, text, integer, text, jsonb),
  public.reno_confirm_repair_brief(text, text, integer) from public, anon, authenticated;
grant execute on function public.reno_claim_repair_operation(text, text, integer, text, text, text, boolean, text, boolean, integer, integer, integer, integer, integer),
  public.reno_finish_repair_operation(text, text, integer, text, text, jsonb, text, integer, text, jsonb),
  public.reno_confirm_repair_brief(text, text, integer) to service_role;
