create function public.reno_enforce_beta_model_call_ceiling()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Share the reservation RPC lock so that deployments and ledger writers agree on the last slot.
  perform pg_catalog.pg_advisory_xact_lock(84350912);
  if exists (select 1 from public.reno_qwen_calls limit 1 offset 499) then
    raise sqlstate 'PT429' using message = 'RenoAI has reached its total Beta AI allowance.';
  end if;
  return new;
end;
$$;

revoke all on function public.reno_enforce_beta_model_call_ceiling() from public, anon, authenticated, service_role;

create trigger reno_beta_model_call_ceiling
before insert on public.reno_qwen_calls
for each row execute function public.reno_enforce_beta_model_call_ceiling();
