\set ON_ERROR_STOP on
begin;

do $$
declare
  v_owner text := 'beta-test-' || gen_random_uuid();
  v_caller text := 'foreign-' || v_owner;
  v_request text := 'repair-1';
  v_other_request text := 'repair-2';
  v_delete_request text := 'repair-3';
  v_home text := 'test-home';
  v_result jsonb;
  v_existing_calls bigint;
  v_analysis jsonb := '{"problem_brief":{"affected_item":"Door"},"is_complete":true,"missing_questions":[]}'::jsonb;
begin
  select count(*) into v_existing_calls from public.reno_qwen_calls;
  insert into public.reno_properties (owner_id, id, data) values (v_owner, v_home, '{}'::jsonb);
  insert into public.reno_requests (owner_id, id, data)
  values (v_owner, v_request, jsonb_build_object('property_id', v_home, 'analysis_stage', 'extract', 'status', 'analysing')),
         (v_owner, v_other_request, jsonb_build_object('property_id', v_home, 'analysis_stage', 'extract', 'status', 'analysing')),
         (v_owner, v_delete_request, jsonb_build_object('property_id', v_home, 'analysis_stage', 'extract', 'status', 'analysing')),
         (v_caller, v_request, jsonb_build_object('property_id', v_home, 'analysis_stage', 'extract', 'status', 'analysing'));

  v_result := public.reno_claim_repair_operation(v_caller, v_request, 1, 'extract',
    v_caller, 'live', true, '', true, 999999, 999999, 1, 3, 999999);
  if v_result->>'state' <> 'not_found' then raise exception 'Foreign home was used: %', v_result; end if;

  v_result := public.reno_claim_repair_operation(v_owner, v_request, 1, 'extract',
    v_owner, 'live', true, '', false, 999999, 999999, 1, 3, 999999);
  if v_result->>'state' <> 'unavailable' then raise exception 'Pause allowed work: %', v_result; end if;

  v_result := public.reno_claim_repair_operation(v_owner, v_request, 1, 'extract',
    v_owner, 'live', true, '', true, 999999, 999999, 1, 3, greatest(v_existing_calls, 1)::integer);
  if v_existing_calls > 0 then
    if v_result->>'state' <> 'beta_limit' then raise exception 'Beta cap allowed work: %', v_result; end if;
    v_result := public.reno_claim_repair_operation(v_owner, v_request, 1, 'extract',
      v_owner, 'live', true, '', true, 999999, 999999, 1, 3, 999999);
  end if;
  if v_result->>'state' <> 'claimed' then raise exception 'Could not claim initial operation: %', v_result; end if;

  v_result := public.reno_claim_repair_operation(v_owner, v_request, 1, 'extract',
    v_owner, 'live', true, '', false, 999999, 999999, 1, 3, 999999);
  if v_result->>'state' <> 'pending' then raise exception 'In-flight refresh did not reuse the operation: %', v_result; end if;
  v_result := public.reno_claim_repair_operation(v_owner, v_other_request, 1, 'extract',
    v_owner, 'live', true, '', true, 999999, 999999, 1, 3, 999999);
  if v_result->>'state' <> 'concurrent_limit' then raise exception 'Concurrent model limit failed: %', v_result; end if;
  if (select count(*) from public.reno_qwen_calls where account_id = v_owner) <> 1 then
    raise exception 'Paused, denied or duplicate requests consumed model reservations';
  end if;

  v_result := public.reno_finish_repair_operation(v_owner, v_request, 1, 'extract', 'complete',
    jsonb_build_object('analysis', v_analysis, 'analysis_source', 'live', 'analysis_stage', 'review', 'brief_version', 1),
    null, null, null, '{"prompt_tokens":20,"completion_tokens":10,"total_tokens":30}'::jsonb);
  if v_result->>'state' <> 'complete' or v_result#>>'{request,revision}' <> '2' then
    raise exception 'Result not atomically persisted: %', v_result;
  end if;
  v_result := public.reno_claim_repair_operation(v_owner, v_request, 1, 'extract',
    v_owner, 'live', true, '', false, 999999, 999999, 1, 3, 999999);
  if v_result->>'state' <> 'complete' or v_result#>>'{request,analysis_stage}' <> 'review' then
    raise exception 'Completed refresh did not return saved result: %', v_result;
  end if;
  if not exists (select 1 from public.reno_repair_operations where owner_id = v_owner and state = 'complete'
    and duration_ms >= 0 and usage->>'total_tokens' = '30') then
    raise exception 'Provider usage/duration not saved';
  end if;

  v_result := public.reno_claim_repair_operation(v_owner, v_request, 2, 'repair',
    v_owner, 'live', true, '', true, 999999, 999999, 1, 3, 999999);
  if v_result->>'state' <> 'stale' then raise exception 'Final analysis started without confirmation: %', v_result; end if;

  v_result := public.reno_confirm_repair_brief(v_owner, v_request, 2);
  if v_result->>'state' <> 'complete' or v_result#>>'{request,confirmation,brief_version}' <> '1'
    or v_result#>>'{request,confirmation,confirmed_at}' not like '%Z' then
    raise exception 'Confirmation was not recorded for the exact brief: %', v_result;
  end if;
  v_result := public.reno_confirm_repair_brief(v_owner, v_request, 2);
  if v_result->>'state' <> 'complete' or v_result#>>'{request,revision}' <> '3' then
    raise exception 'Duplicate confirmation changed the record: %', v_result;
  end if;

  v_result := public.reno_claim_repair_operation(v_owner, v_request, 3, 'repair',
    v_owner, 'live', true, '', true, 1, 999999, 1, 3, 999999);
  if v_result->>'state' <> 'account_limit' then raise exception 'Daily account limit allowed work: %', v_result; end if;
  v_result := public.reno_claim_repair_operation(v_owner, v_request, 3, 'repair',
    v_owner, 'live', true, '', true, 999999, 999999, 1, 1, 999999);
  if v_result->>'state' <> 'frequency_limit' then raise exception 'Short-window limit allowed work: %', v_result; end if;
  v_result := public.reno_claim_repair_operation(v_owner, v_request, 3, 'repair',
    v_owner, 'live', true, '', true, 999999, 999999, 1, 3, 999999);
  if v_result->>'state' <> 'claimed' then raise exception 'Confirmed repair could not start: %', v_result; end if;

  update public.reno_requests set revision = 4,
    data = (data - 'confirmation') || jsonb_build_object('analysis_stage', 'review', 'brief_version', 2, 'edited', true)
    where owner_id = v_owner and id = v_request;
  v_result := public.reno_finish_repair_operation(v_owner, v_request, 3, 'repair', 'complete',
    '{"project":{"late":true}}'::jsonb, null, null, null, null);
  if v_result->>'state' <> 'stale' or exists (
    select 1 from public.reno_requests where owner_id = v_owner and id = v_request and data ? 'project'
  ) then raise exception 'Late result overwrote the edited brief: %', v_result; end if;

  v_result := public.reno_claim_repair_operation(v_owner, v_other_request, 1, 'extract',
    v_owner, 'live', true, '', true, 999999, 999999, 1, 3, 999999);
  if v_result->>'state' <> 'claimed' then raise exception 'Could not claim second request: %', v_result; end if;
  v_result := public.reno_finish_repair_operation(v_owner, v_other_request, 1, 'extract', 'unknown',
    null, 'provider_outcome_unknown', 502, null, null);
  if v_result->>'state' <> 'unknown' then raise exception 'Ambiguous outcome not retained: %', v_result; end if;
  v_result := public.reno_claim_repair_operation(v_owner, v_other_request, 1, 'extract',
    v_owner, 'live', true, '', true, 999999, 999999, 1, 3, 999999);
  if v_result->>'state' <> 'unknown' then raise exception 'Unknown outcome was automatically resubmitted: %', v_result; end if;

  v_result := public.reno_claim_repair_operation(v_owner, v_other_request, 1, 'extract',
    v_owner, 'live', true, '', true, 999999, 999999, 1, 3, (v_existing_calls + 3)::integer);
  if v_result->>'state' <> 'unknown' then raise exception 'Saved unknown state was not readable at the Beta cap: %', v_result; end if;
  v_result := public.reno_claim_repair_operation(v_owner, v_other_request, 1, 'clarify',
    v_owner, 'live', true, '', true, 999999, 999999, 1, 3, 999999);
  if v_result->>'state' <> 'stale' then raise exception 'Wrong phase started clarification: %', v_result; end if;

  v_result := public.reno_claim_repair_operation(v_owner, v_delete_request, 1, 'extract',
    v_owner, 'demo', false, '', true, 999999, 999999, 1, 3, 999999);
  if v_result->>'state' <> 'claimed' then raise exception 'Could not start deletion test: %', v_result; end if;
  update public.reno_requests set deleted_at = clock_timestamp(), revision = 2, data = '{}'::jsonb
    where owner_id = v_owner and id = v_delete_request;
  v_result := public.reno_finish_repair_operation(v_owner, v_delete_request, 1, 'extract', 'complete',
    '{"project":{"late":true}}'::jsonb, null, null, null, null);
  if v_result->>'state' <> 'stale' or exists (
    select 1 from public.reno_requests where owner_id = v_owner and id = v_delete_request
      and (deleted_at is null or data ? 'project')
  ) then raise exception 'A delayed operation restored a deleted record: %', v_result; end if;

  v_result := public.reno_confirm_repair_brief(v_owner, v_request, 4);
  if v_result->>'state' <> 'complete' then raise exception 'Edited brief could not be reconfirmed: %', v_result; end if;
  v_result := public.reno_claim_repair_operation(v_owner, v_request, 5, 'repair',
    v_owner, 'live', true, '', true, 999999, 999999, 1, 3, (v_existing_calls + 3)::integer);
  if v_result->>'state' <> 'beta_limit' then raise exception 'Cumulative Beta cap did not include unknown/deleted calls: %', v_result; end if;
  v_result := public.reno_claim_repair_operation(v_owner, v_request, 5, 'repair',
    v_owner, 'live', false, '', true, 999999, 999999, 1, 3, (v_existing_calls + 3)::integer);
  if v_result->>'state' <> 'claimed' then raise exception 'Deterministic hazard result was mistakenly metered: %', v_result; end if;
  if (select count(*) from public.reno_qwen_calls where account_id = v_owner) <> 3 then
    raise exception 'Operation replay or cleanup changed the model ledger';
  end if;
end;
$$;

rollback;
