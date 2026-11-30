alter table public.reno_repair_operations
  add column preparation_retries smallint not null default 0 check (preparation_retries between 0 and 2);

alter function public.reno_claim_repair_operation(text, text, integer, text, text, text, boolean, text, boolean,
  integer, integer, integer, integer, integer, integer, boolean) rename to reno_claim_initial_repair_operation;

revoke all on function public.reno_claim_initial_repair_operation(text, text, integer, text, text, text, boolean, text, boolean,
  integer, integer, integer, integer, integer, integer, boolean) from public, anon, authenticated, service_role;

create function public.reno_claim_repair_operation(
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
  v_result jsonb;
  v_operation public.reno_repair_operations%rowtype;
  v_now timestamptz;
  v_day date;
begin
  -- The original claim checks ownership, current revision, fingerprint, and the status window.
  -- It also holds the request lock until this transaction returns.
  v_result := public.reno_claim_initial_repair_operation(p_owner_id, p_request_id, p_revision, p_stage,
    p_account_id, p_source, p_uses_model, p_fingerprint, p_start_allowed, p_account_daily_limit,
    p_site_daily_limit, p_account_concurrent_limit, p_account_per_minute_limit, p_beta_call_limit,
    p_status_limit, p_status_only);
  if v_result ->> 'state' <> 'failed' or p_status_only or p_start_allowed is distinct from true then
    return v_result;
  end if;

  select * into v_operation from public.reno_repair_operations
    where owner_id = p_owner_id and request_id = p_request_id and revision = p_revision and stage = p_stage
      and account_id = p_account_id and source = p_source and uses_model = p_uses_model
      and state = 'failed' and error_category = 'pre_dispatch_retryable' and preparation_retries < 2;
  -- A crashed or timed-out worker can still resume, so an expired lease is never reclaimed.
  -- Only a worker that exited its preparation code can publish this retryable category.
  if not found then return v_result; end if;

  if p_uses_model then
    perform pg_catalog.pg_advisory_xact_lock(84350912);
    v_now := clock_timestamp();
    v_day := (v_now at time zone 'UTC')::date;
    if not exists (select 1 from public.reno_qwen_calls c where c.id = v_operation.qwen_call_id
      and c.dispatch_started_at is null and c.usage_day = v_day) then
      return v_result;
    end if;
    if (select count(*) from public.reno_repair_operations where account_id = p_account_id
      and uses_model and state = 'pending' and expires_at > v_now) >= p_account_concurrent_limit then
      return jsonb_build_object('state', 'concurrent_limit');
    end if;
  else
    v_now := clock_timestamp();
  end if;

  -- Reuse the already-counted reservation. The dispatch RPC still authorizes at most one actual call.
  update public.reno_repair_operations set state = 'pending', started_at = v_now, expires_at = v_now + interval '55 seconds',
    finished_at = null, error_category = null, error_status = null, error_message = null,
    preparation_retries = preparation_retries + 1
    where id = v_operation.id;
  return jsonb_build_object('state', 'claimed');
end;
$$;

revoke all on function public.reno_claim_repair_operation(text, text, integer, text, text, text, boolean, text, boolean,
  integer, integer, integer, integer, integer, integer, boolean) from public, anon, authenticated;
grant execute on function public.reno_claim_repair_operation(text, text, integer, text, text, text, boolean, text, boolean,
  integer, integer, integer, integer, integer, integer, boolean) to service_role;
