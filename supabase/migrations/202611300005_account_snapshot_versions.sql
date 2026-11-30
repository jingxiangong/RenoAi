-- A compact owner snapshot version avoids transmitting unchanged row payloads.
-- Every supported mutation advances the row revision or changes the active key set.
create function public.reno_take_account_snapshot(p_owner_id text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.reno_take_account_data_slot(p_owner_id) then return null; end if;
  return (
    select md5(coalesce(jsonb_agg(jsonb_build_array(kind, id, revision) order by kind, id)::text, '[]'))
    from (
      select 'p' as kind, id, revision from public.reno_properties where owner_id = p_owner_id and deleted_at is null
      union all
      select 'r' as kind, id, revision from public.reno_requests where owner_id = p_owner_id and deleted_at is null
    ) active
  );
end;
$$;
revoke all on function public.reno_take_account_snapshot(text) from public, anon, authenticated;
grant execute on function public.reno_take_account_snapshot(text) to service_role;

-- Vercel confirms that the configured project has reached this migration before a cloud build.
create function public.reno_release_schema_version()
returns text
language sql
stable
set search_path = ''
as $$ select '202611300005'::text $$;
revoke all on function public.reno_release_schema_version() from public, anon, authenticated;
grant execute on function public.reno_release_schema_version() to service_role;
