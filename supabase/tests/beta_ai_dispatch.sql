\set ON_ERROR_STOP on
begin;

do $$
declare
  v_owner text := 'dispatch-test-' || gen_random_uuid();
  v_home text := 'home';
  v_today date := (clock_timestamp() at time zone 'UTC')::date;
  v_before bigint;
  v_result jsonb;
  v_call bigint;
begin
  -- Yesterday's reservation consumes the lifetime budget without consuming today's account slot.
  insert into public.reno_qwen_calls (account_id, request_id, stage, usage_day, created_at)
    values (v_owner, 'yesterday', 'extract', v_today - 1, (v_today - 1)::timestamp at time zone 'UTC');
  select count(*) into v_before from public.reno_qwen_calls;

  insert into public.reno_properties (owner_id, id, data) values (v_owner, v_home, '{}');
  insert into public.reno_requests (owner_id, id, data)
    select v_owner, id, jsonb_build_object('property_id', v_home, 'status', 'analysing', 'analysis_stage', 'extract')
    from unnest(array['extract', 'cancel', 'lease', 'restart']) id;

  v_result := public.reno_claim_repair_operation(v_owner, 'extract', 1, 'extract', v_owner,
    'live', true, '', true, 1, 999999, 1, 3, 999999, 2, true);
  if v_result->>'state' is distinct from 'not_found' then raise exception 'Status read started new work: %', v_result; end if;

  v_result := public.reno_claim_repair_operation(v_owner, 'extract', 1, 'extract', v_owner,
    'live', true, '', true, 1, 999999, 1, 3, v_before::integer);
  if v_result->>'state' is distinct from 'beta_limit' then raise exception 'Prior UTC days were omitted from Beta limit: %', v_result; end if;

  v_result := public.reno_claim_repair_operation(v_owner, 'extract', 1, 'extract', v_owner,
    'live', true, '', true, 1, 999999, 1, 3, 999999);
  if v_result->>'state' is distinct from 'claimed' then raise exception 'UTC date change did not reopen daily cap: %', v_result; end if;
  select qwen_call_id into strict v_call from public.reno_repair_operations where owner_id = v_owner and request_id = 'extract';
  if not exists (select 1 from public.reno_qwen_calls where id = v_call and usage_day = v_today and dispatch_started_at is null) then
    raise exception 'Reservation incorrectly assumes a dispatch';
  end if;

  v_result := public.reno_claim_repair_operation(v_owner, 'extract', 1, 'extract', v_owner,
    'live', true, '', true, 1, 999999, 1, 3, 999999, 2, true);
  if v_result->>'state' is distinct from 'pending' then raise exception 'Status read did not return pending: %', v_result; end if;
  v_result := public.reno_claim_repair_operation(v_owner, 'extract', 1, 'extract', v_owner,
    'live', true, '', true, 1, 999999, 1, 3, 999999, 2);
  if v_result->>'state' is distinct from 'status_frequency_limit' then raise exception 'Direct replay bypassed the status budget: %', v_result; end if;
  v_result := public.reno_claim_repair_operation(v_owner, 'cancel', 1, 'extract', v_owner,
    'live', true, '', true, 1, 999999, 1, 3, 999999, 2);
  if v_result->>'state' is distinct from 'account_limit' then raise exception 'Status budget replaced the model cap: %', v_result; end if;

  update public.reno_repair_operations set expires_at = clock_timestamp() + interval '10 seconds'
    where owner_id = v_owner and request_id = 'extract';
  if public.reno_begin_qwen_dispatch(v_owner, 'extract', 1, 'extract') is distinct from true then
    raise exception 'Fresh reservation could not dispatch';
  end if;
  if not exists (select 1 from public.reno_repair_operations where owner_id = v_owner and request_id = 'extract'
    and state = 'pending' and expires_at > clock_timestamp() + interval '35 seconds') then
    raise exception 'Provider dispatch did not retain enough time to save its outcome';
  end if;
  if public.reno_begin_qwen_dispatch(v_owner, 'extract', 1, 'extract') is distinct from false then
    raise exception 'Second dispatch was authorized';
  end if;
  update public.reno_requests set revision = 2 where owner_id = v_owner and id = 'extract';
  v_result := public.reno_finish_repair_operation(v_owner, 'extract', 1, 'extract', 'complete', '{}', null, null, null,
    '{"total_tokens":20}', 200, true);
  if v_result->>'state' is distinct from 'stale' then raise exception 'Late result was applied: %', v_result; end if;
  if not exists (
    select 1 from public.reno_qwen_calls where id = v_call and dispatch_started_at is not null and provider_http_status = 200
      and provider_output_valid and provider_usage = '{"total_tokens":20}'
  ) then raise exception 'Returned provider usage/validity was lost after a stale edit'; end if;

  v_result := public.reno_claim_repair_operation(v_owner, 'cancel', 1, 'extract', v_owner,
    'live', true, '', true, 99, 999999, 1, 3, 999999);
  if v_result->>'state' is distinct from 'claimed' then raise exception 'Could not start cancellation case: %', v_result; end if;
  update public.reno_requests set revision = 2, deleted_at = clock_timestamp() where owner_id = v_owner and id = 'cancel';
  if public.reno_begin_qwen_dispatch(v_owner, 'cancel', 1, 'extract') is distinct from false then
    raise exception 'Deleted request was authorized for dispatch';
  end if;
  v_result := public.reno_finish_repair_operation(v_owner, 'cancel', 1, 'extract', 'failed', null, 'operation_failed', 409, null, null);
  if v_result->>'state' is distinct from 'stale' then raise exception 'Deleted request was restored: %', v_result; end if;

  v_result := public.reno_claim_repair_operation(v_owner, 'lease', 1, 'extract', v_owner,
    'live', true, '', true, 99, 999999, 1, 3, 999999);
  if v_result->>'state' is distinct from 'claimed' then raise exception 'Could not start expired lease case: %', v_result; end if;
  update public.reno_repair_operations set expires_at = clock_timestamp() - interval '1 second'
    where owner_id = v_owner and request_id = 'lease';
  if public.reno_begin_qwen_dispatch(v_owner, 'lease', 1, 'extract') is distinct from false then
    raise exception 'Expired reservation was authorized for dispatch';
  end if;
  v_result := public.reno_claim_repair_operation(v_owner, 'lease', 1, 'extract', v_owner,
    'live', true, '', true, 99, 999999, 1, 3, 999999, 30, true);
  if v_result->>'state' is distinct from 'failed' then raise exception 'Expired operation with no dispatch did not fail: %', v_result; end if;

  v_result := public.reno_claim_repair_operation(v_owner, 'restart', 1, 'extract', v_owner,
    'live', true, '', true, 99, 999999, 1, 4, 999999);
  if v_result->>'state' is distinct from 'claimed' then raise exception 'Could not start dispatch with lost worker: %', v_result; end if;
  if public.reno_begin_qwen_dispatch(v_owner, 'restart', 1, 'extract') is distinct from true then
    raise exception 'Could not dispatch lost worker fixture';
  end if;
  update public.reno_repair_operations set expires_at = clock_timestamp() - interval '1 second'
    where owner_id = v_owner and request_id = 'restart';
  v_result := public.reno_claim_repair_operation(v_owner, 'restart', 1, 'extract', v_owner,
    'live', true, '', true, 99, 999999, 1, 4, 999999);
  if v_result->>'state' is distinct from 'unknown' then raise exception 'Dispatched operation after expired lease was re-run: %', v_result; end if;

  update public.reno_ai_status_windows set expires_at = clock_timestamp() - interval '1 second' where account_id = v_owner;
  perform public.reno_prune_ai_status_windows(200);
  if exists (select 1 from public.reno_ai_status_windows where account_id = v_owner) then
    raise exception 'Expired status window was not pruned';
  end if;
  if (select count(*) from public.reno_qwen_calls where account_id = v_owner) <> 5
    or (select count(*) from public.reno_qwen_calls where account_id = v_owner and dispatch_started_at is not null) <> 2 then
    raise exception 'Reservation and dispatch counts diverged from expected outcomes';
  end if;
end;
$$;

do $$
declare
  v_owner text := 'preparation-test-' || gen_random_uuid();
  v_result jsonb;
  v_limit constant integer := 10000;
begin
  insert into public.reno_properties (owner_id, id, data) values (v_owner, 'home', '{}');
  insert into public.reno_requests (owner_id, id, data)
    select v_owner, id, '{"property_id":"home","status":"analysing","analysis_stage":"extract"}'::jsonb
    from unnest(array['retry', 'spent']) id;

  for attempt in 1..3 loop
    v_result := public.reno_claim_repair_operation(v_owner, 'retry', 1, 'extract', v_owner,
      'live', true, '', true, 1, v_limit, 1, 1, v_limit);
    if v_result->>'state' is distinct from 'claimed' then raise exception 'Safe retry failed: %', v_result; end if;
    v_result := public.reno_finish_repair_operation(v_owner, 'retry', 1, 'extract', 'failed', null,
      'pre_dispatch_retryable', 503, 'Failed to prepare the saved photos.', null);
    if v_result->>'state' is distinct from 'failed' then raise exception 'Could not record safe retry: %', v_result; end if;
    v_result := public.reno_claim_repair_operation(v_owner, 'retry', 1, 'extract', v_owner,
      'live', true, '', false, 1, v_limit, 1, 1, v_limit, 30, true);
    if v_result->>'state' is distinct from 'failed' then raise exception 'Status restarted work: %', v_result; end if;
  end loop;
  v_result := public.reno_claim_repair_operation(v_owner, 'retry', 1, 'extract', v_owner,
    'live', true, '', true, 1, v_limit, 1, 1, v_limit);
  if v_result->>'state' is distinct from 'failed' then raise exception 'Preparation retry cap bypassed: %', v_result; end if;
  if (select count(*) from public.reno_qwen_calls where account_id = v_owner and request_id = 'retry') <> 1 then
    raise exception 'Preparation retry consumed extra reservations';
  end if;

  v_result := public.reno_claim_repair_operation(v_owner, 'spent', 1, 'extract', v_owner,
    'live', true, '', true, 2, v_limit, 1, 2, v_limit);
  if v_result->>'state' is distinct from 'claimed' then raise exception 'Could not reserve spent-dispatch fixture: %', v_result; end if;
  if public.reno_begin_qwen_dispatch(v_owner, 'spent', 1, 'extract') is distinct from true then
    raise exception 'Could not authorize spent-dispatch fixture';
  end if;
  perform public.reno_finish_repair_operation(v_owner, 'spent', 1, 'extract', 'failed', null,
    'pre_dispatch_retryable', 503, 'Even a retryable category must not reopen this dispatch.', null);
  v_result := public.reno_claim_repair_operation(v_owner, 'spent', 1, 'extract', v_owner,
    'live', true, '', true, 2, v_limit, 1, 2, v_limit);
  if v_result->>'state' is distinct from 'failed' then raise exception 'Spent dispatch was reclaimed: %', v_result; end if;
end;
$$;

rollback;
