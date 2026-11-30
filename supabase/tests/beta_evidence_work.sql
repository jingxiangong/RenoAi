\set ON_ERROR_STOP on
begin;

do $$
declare
  owner_key text := md5(random()::text) || md5(clock_timestamp()::text);
  other_owner text := md5(random()::text) || md5(clock_timestamp()::text);
  request_id text := 'evidence_work';
  today date := (clock_timestamp() at time zone 'UTC')::date;
  photo text := owner_key || '/evidence_work/00000000-0000-0000-0000-000000000001.jpg';
  legacy_photo text := owner_key || '/evidence_work/00000000-0000-0000-0000-000000000099.jpg';
  other_photo text := other_owner || '/evidence_work/00000000-0000-0000-0000-000000000100.jpg';
  claim record;
begin
  -- Exercise deterministic limits without retaining synthetic changes in staging.
  insert into public.reno_evidence_daily_usage (usage_day, subject) values (today, '')
    on conflict (usage_day, subject) do update set uploads = 0, read_links = 0, source_bytes = 0;
  insert into public.reno_properties (owner_id, id, data) values (owner_key, 'home', '{}');
  insert into public.reno_requests (owner_id, id, data) values
    (owner_key, request_id, '{"property_id":"home","status":"draft"}'),
    (other_owner, request_id, jsonb_build_object(
      'evidence', jsonb_build_object('photos', jsonb_build_array(jsonb_build_object('storage_path', other_photo)))
    ));
  if public.reno_reserve_evidence(owner_key, request_id, photo, 'image/jpeg', 123, 100000000, 1000000000)
    is distinct from 'allowed' then
    raise exception 'A valid upload start was denied';
  end if;
  select * into strict claim from public.reno_claim_evidence_verification(owner_key, request_id, photo);
  if claim.status <> 'allowed' or claim.content_type <> 'image/jpeg' or claim.declared_bytes <> 123 then
    raise exception 'Verification did not claim the expected upload: %', claim;
  end if;
  if (select status from public.reno_claim_evidence_verification(owner_key, request_id, photo)) <> 'rate_limit'
    or (select status from public.reno_claim_evidence_verification(other_owner, request_id, photo)) <> 'not_found' then
    raise exception 'Concurrent or wrong-account verification was not blocked';
  end if;
  if not public.reno_complete_evidence(owner_key, request_id, photo, 123)
    or (select status from public.reno_claim_evidence_verification(owner_key, request_id, photo)) <> 'ready' then
    raise exception 'An already ready upload was not recognized';
  end if;

  update public.reno_evidence_daily_usage set uploads = 20 where subject = owner_key and usage_day = today;
  if public.reno_reserve_evidence(owner_key, request_id, legacy_photo, 'image/jpeg', 123, 100000000, 1000000000)
    is distinct from 'daily_account_limit' then
    raise exception 'The account upload cutoff did not block a new authorization';
  end if;

  update public.reno_requests r set data = r.data || jsonb_build_object(
    'evidence', jsonb_build_object('photos', jsonb_build_array(jsonb_build_object('storage_path', legacy_photo))))
    where r.owner_id = owner_key and r.id = request_id;
  for i in 1..3 loop
    if public.reno_reserve_media_link(owner_key, request_id, legacy_photo, 60) is distinct from 'allowed' then
      raise exception 'Legacy media access % was unexpectedly denied', i;
    end if;
  end loop;
  if public.reno_reserve_media_link(owner_key, request_id, legacy_photo, 60) is distinct from 'daily_account_limit'
    or public.reno_reserve_media_link(other_owner, request_id, other_photo, 60) is distinct from 'allowed' then
    raise exception 'The read-byte cutoff did not isolate the accounts';
  end if;
  update public.reno_evidence_daily_usage set source_bytes = 1000000000 where subject = '' and usage_day = today;
  if public.reno_reserve_media_link(other_owner, request_id, other_photo, 60) is distinct from 'daily_site_limit' then
    raise exception 'The site read-byte cutoff did not prevent another authorization';
  end if;
end;
$$;

rollback;
