\set ON_ERROR_STOP on
begin;
set local role service_role;

do $$
declare
  owner_key text := md5(random()::text) || md5(clock_timestamp()::text);
  other_owner text := md5(random()::text) || md5(clock_timestamp()::text);
  empty_version text := public.reno_take_account_snapshot(owner_key);
  home_version text;
  repair_version text;
begin
  insert into public.reno_properties (owner_id, id, data) values (owner_key, 'home', '{}');
  home_version := public.reno_take_account_snapshot(owner_key);
  if home_version is null or home_version = empty_version then
    raise exception 'Snapshot did not observe a new home';
  end if;
  insert into public.reno_requests (owner_id, id, data) values (owner_key, 'repair', '{}');
  repair_version := public.reno_take_account_snapshot(owner_key);
  if repair_version is null or repair_version = home_version
    or public.reno_take_account_snapshot(owner_key) is distinct from repair_version
    or public.reno_take_account_snapshot(other_owner) is distinct from empty_version then
    raise exception 'Snapshot changed another account or ignored a new repair';
  end if;
  update public.reno_requests set revision = revision + 1 where owner_id = owner_key and id = 'repair';
  if public.reno_take_account_snapshot(owner_key) = repair_version then
    raise exception 'Snapshot did not observe a newer repair revision';
  end if;
  update public.reno_requests set deleted_at = now() where owner_id = owner_key and id = 'repair';
  if public.reno_take_account_snapshot(owner_key) is distinct from home_version then
    raise exception 'Snapshot kept a soft-deleted repair active';
  end if;
end;
$$;

rollback;
