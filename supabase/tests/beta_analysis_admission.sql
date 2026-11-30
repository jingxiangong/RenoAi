\set ON_ERROR_STOP on
begin;

do $$
declare
  v_in_same_partition text := '00' || repeat('a', 62);
  v_in_other_partition text := '01' || repeat('a', 62);
  v_account_limited text := '02' || repeat('a', 62);
  v_minute timestamptz := date_trunc('minute', clock_timestamp());
  v_today date := (clock_timestamp() at time zone 'UTC')::date;
  v_fixed_time constant timestamptz := '2026-01-01 00:00:00+00';
  v_owner text;
begin
  if has_function_privilege('anon', 'public.reno_resolve_account_for_analysis(text,text,text)', 'execute')
    or has_function_privilege('authenticated', 'public.reno_resolve_account_for_analysis(text,text,text)', 'execute')
    or not has_function_privilege('service_role', 'public.reno_resolve_account_for_analysis(text,text,text)', 'execute')
    or has_function_privilege('service_role', 'public.reno_take_ai_admission_bucket(text,timestamptz,date,integer,integer)', 'execute')
    or has_table_privilege('anon', 'public.reno_ai_admission_windows', 'select')
    or has_table_privilege('authenticated', 'public.reno_ai_admission_windows', 'update') then
    raise exception 'Admission counters are directly writable or available to a public database role';
  end if;

  for attempt in 1..24 loop
    if not public.reno_take_ai_admission_bucket('test', v_fixed_time, '2026-01-01', 24, 25) then
      raise exception 'Valid admission refused before a window reached its limit';
    end if;
  end loop;
  if public.reno_take_ai_admission_bucket('test', v_fixed_time, '2026-01-01', 24, 25) then
    raise exception 'Minute admission was unbounded';
  end if;
  if not public.reno_take_ai_admission_bucket('test', v_fixed_time + interval '1 minute', '2026-01-01', 24, 25)
    or public.reno_take_ai_admission_bucket('test', v_fixed_time + interval '2 minutes', '2026-01-01', 24, 25)
    or not public.reno_take_ai_admission_bucket('test', v_fixed_time + interval '1 day', '2026-01-02', 24, 25) then
    raise exception 'Minute and UTC-day resets did not maintain separate budgets';
  end if;

  insert into public.reno_ai_admission_windows (scope, minute_start, day_start, minute_hits, day_hits)
    values ('site:0', v_minute, v_today, 1, 256), ('account:' || v_account_limited, v_minute, v_today, 1, 64)
    on conflict (scope) do update set minute_start = excluded.minute_start, day_start = excluded.day_start,
      minute_hits = excluded.minute_hits, day_hits = excluded.day_hits;

  select owner_id into strict v_owner from public.reno_resolve_account_for_analysis(v_in_same_partition, null, null);
  if v_owner is not null
    or exists (select 1 from public.reno_ai_admission_windows where scope = 'account:' || v_in_same_partition)
    or exists (select 1 from public.reno_accounts where account_id = v_in_same_partition) then
    raise exception 'A saturated partition admitted work or stored an unadmitted account';
  end if;
  select owner_id into strict v_owner from public.reno_resolve_account_for_analysis(v_account_limited, null, null);
  if v_owner is not null then raise exception 'Per-account day limit was bypassed'; end if;

  delete from public.reno_ai_admission_windows where scope = 'site:1';
  select owner_id into strict v_owner from public.reno_resolve_account_for_analysis(v_in_other_partition, null, null);
  if v_owner is distinct from v_in_other_partition then raise exception 'An independent partition could not admit work'; end if;

  perform public.reno_prune_ai_status_windows(200);
  if exists (select 1 from public.reno_ai_admission_windows where scope = 'test') then
    raise exception 'The scheduled AI window cleanup did not prune expired admission counters';
  end if;
end;
$$;

rollback;
