\set ON_ERROR_STOP on
begin;

do $$
declare
  v_owner text := 'beta-ceiling-test-' || gen_random_uuid();
  v_today date := (clock_timestamp() at time zone 'UTC')::date;
  v_prior bigint;
  v_result jsonb;
begin
  perform pg_catalog.pg_advisory_xact_lock(84350912);
  select count(*) into v_prior from public.reno_qwen_calls;
  if v_prior >= 500 then raise exception 'Use an isolated test database with fewer than 500 reservations'; end if;

  -- Populate the ledger with historical fixtures only. These rows never dispatch to a provider.
  insert into public.reno_qwen_calls (account_id, request_id, stage, usage_day)
    select v_owner, 'historical-' || n, 'extract', v_today - 1
    from generate_series(1, 499 - v_prior) n;

  insert into public.reno_properties (owner_id, id, data) values (v_owner, 'home', '{}');
  insert into public.reno_requests (owner_id, id, data)
    select v_owner, id, '{"property_id":"home","status":"analysing","analysis_stage":"extract"}'::jsonb
    from unnest(array['last-slot', 'over-ceiling']) id;

  v_result := public.reno_claim_repair_operation(v_owner, 'last-slot', 1, 'extract', v_owner,
    'live', true, '', true, 12, 120, 2, 3, 1000);
  if v_result->>'state' is distinct from 'claimed' then raise exception 'The 500th reservation was denied: %', v_result; end if;

  begin
    perform public.reno_claim_repair_operation(v_owner, 'over-ceiling', 1, 'extract', v_owner,
      'live', true, '', true, 12, 120, 2, 3, 1000);
    raise exception 'The database accepted a 501st reservation with an inflated RPC limit';
  exception when sqlstate 'PT429' then
    null;
  end;

  if (select count(*) from public.reno_qwen_calls) <> 500 or exists (
    select 1 from public.reno_repair_operations where owner_id = v_owner and request_id = 'over-ceiling'
  ) then raise exception 'The rejected call created a reservation or operation'; end if;
end;
$$;

rollback;
