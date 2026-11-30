\set ON_ERROR_STOP on
begin;
set local role service_role;

do $$
declare
  owner_key text := md5(random()::text) || md5(clock_timestamp()::text);
  other_owner text := md5(random()::text) || md5(clock_timestamp()::text);
  retention_owner text := md5(random()::text) || md5(clock_timestamp()::text);
  batch record;
  photo text := retention_owner || '/fresh_request/00000000-0000-0000-0000-000000000000.jpg';
begin
  insert into public.reno_properties (owner_id, id, data)
    select owner_key, 'home_' || i, '{}'::jsonb from generate_series(1, 25) i;
  begin
    insert into public.reno_properties (owner_id, id, data) values (owner_key, 'excess_home', '{}');
    raise exception 'Active home capacity did not stop a new record';
  exception when sqlstate 'RA002' then null;
  end;

  update public.reno_properties set deleted_at = now() where owner_id = owner_key and id = 'home_1';
  insert into public.reno_properties (owner_id, id, data) values (owner_key, 'replacement_home', '{}');
  insert into public.reno_properties (owner_id, id, data, deleted_at)
    select owner_key, 'retired_' || i, '{}'::jsonb, now() from generate_series(1, 474) i;
  begin
    insert into public.reno_properties (owner_id, id, data, deleted_at) values (owner_key, 'excess_tombstone', '{}', now());
    raise exception 'Retained record capacity did not stop a new tombstone';
  exception when sqlstate 'RA001' then null;
  end;
  insert into public.reno_properties (owner_id, id, data) values (other_owner, 'another_home', '{}');

  insert into public.reno_requests (owner_id, id, data)
    select owner_key, 'request_' || i, '{}'::jsonb from generate_series(1, 100) i;
  begin
    insert into public.reno_requests (owner_id, id, data) values (owner_key, 'excess_request', '{}');
    raise exception 'Active repair capacity did not stop a new record';
  exception when sqlstate 'RA002' then null;
  end;

  for i in 1..90 loop
    if not public.reno_take_account_data_slot(owner_key) then
      raise exception 'Account API rejected request % too early', i;
    end if;
  end loop;
  if public.reno_take_account_data_slot(owner_key) or not public.reno_take_account_data_slot(other_owner) then
    raise exception 'Account API window did not limit one account independently';
  end if;

  insert into public.reno_properties (owner_id, id, data, updated_at)
    values (retention_owner, 'retained_home', '{"name":"Keep this home"}', '1900-01-01T00:00:00Z');
  insert into public.reno_requests (owner_id, id, data, updated_at) values
    (retention_owner, 'old_request', '{"description":"Remove this private report"}', '1900-01-01T00:00:00Z'),
    (retention_owner, 'old_request_two', '{"description":"Drain the second page too"}', '1900-01-02T00:00:00Z'),
    (retention_owner, 'fresh_request', '{"property_id":"retained_home","status":"draft"}', now());

  select * into strict batch from public.reno_claim_evidence_cleanup_batch('1900-01-03T00:00:00Z', 1);
  if batch.expired_repairs <> 1 or not batch.more_work or batch.entries <> '[]'::jsonb then
    raise exception 'A text-only retention batch lost progress: %', batch;
  end if;
  select * into strict batch from public.reno_claim_evidence_cleanup_batch('1900-01-03T00:00:00Z', 1);
  if batch.expired_repairs <> 1 then
    raise exception 'The next retention batch did not expire its repair: %', batch;
  end if;
  if not exists (
    select 1 from public.reno_properties where owner_id = retention_owner and id = 'retained_home'
      and deleted_at is null and data->>'name' = 'Keep this home'
  ) or not exists (
    select 1 from public.reno_requests where owner_id = retention_owner and id = 'fresh_request' and deleted_at is null
  ) or exists (
    select 1 from public.reno_requests where owner_id = retention_owner and id like 'old_request%'
      and (deleted_at is null or data is distinct from jsonb_build_object('id', id))
  ) then
    raise exception 'Retention erased a reusable home or recent repair, or failed to scrub an expired repair';
  end if;
  if public.reno_reserve_evidence(retention_owner, 'fresh_request', photo, 'image/jpeg', 100, 1000000000, 1000000000)
    is distinct from 'allowed' then
    raise exception 'A retained home could not be used for a photo';
  end if;
  update public.reno_evidence_objects set token_expires_at = now(), cleanup_after = '1900-01-01T00:00:00Z'
    where path = photo;
  select * into strict batch from public.reno_claim_evidence_cleanup_batch('1900-01-03T00:00:00Z', 1);
  if batch.entries->0->>'path' is distinct from photo then
    raise exception 'The expired reservation was not claimed: %', batch;
  end if;
  if public.reno_finish_evidence_cleanup(jsonb_set(batch.entries, '{0,cleanup_attempts}', '0')) <> 0
    or public.reno_finish_evidence_cleanup(batch.entries) <> 1
    or public.reno_finish_evidence_cleanup(batch.entries) <> 0 then
    raise exception 'Evidence completion did not verify the lease or failed to handle replay';
  end if;
end;
$$;

rollback;
