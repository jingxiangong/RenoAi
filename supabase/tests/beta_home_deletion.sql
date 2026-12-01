\set ON_ERROR_STOP on
begin;
set local role service_role;

do $$
declare
  owner_a text := md5(random()::text) || md5(clock_timestamp()::text);
  owner_b text := md5(random()::text) || md5(clock_timestamp()::text);
  unknown_owner text := md5(random()::text) || md5(clock_timestamp()::text);
  home_id text := 'cascade_home';
  draft_id text := 'draft_repair';
  report_id text := 'saved_report';
  photo text := owner_a || '/draft_repair/00000000-0000-0000-0000-000000000001.jpg';
  preview jsonb := '{"id":"draft_repair","property_id":"cascade_home","description":"Own private detail",
    "status":"draft","analysis_stage":"extract","evidence":{"photos":[],"videos":[]}}';
  result jsonb;
  expected jsonb := '{"status":"ok","revision":2,"deletedRepairs":[
    {"id":"draft_repair","revision":3},{"id":"saved_report","revision":2}]}';
begin
  insert into public.reno_properties (owner_id, id, data) values
    (owner_a, home_id, '{"name":"Target home"}'), (owner_a, 'other_home', '{}'), (owner_b, home_id, '{}');
  insert into public.reno_requests (owner_id, id, data) values
    (owner_a, draft_id, preview),
    (owner_a, report_id, '{"id":"saved_report","property_id":"cascade_home","project":{"details":"Private report"}}'),
    (owner_a, 'other_repair', '{"property_id":"other_home"}'),
    (owner_b, draft_id, preview);
  if public.reno_reserve_evidence(owner_a, draft_id, photo, 'image/jpeg', 100, 100000000, 1000000000) is distinct from 'allowed'
    or not public.reno_complete_evidence(owner_a, draft_id, photo, 100) then
    raise exception 'Could not prepare evidence fixture';
  end if;
  preview := jsonb_set(preview, '{evidence,photos}',
    jsonb_build_array(jsonb_build_object('storage_path', photo)));
  update public.reno_requests set data = preview, revision = revision + 1
    where owner_id = owner_a and id = draft_id;

  if public.reno_mutate_record(owner_a, 'property', home_id, 1, 'legacy_delete', true)->>'status' is distinct from 'property_in_use'
    or public.reno_delete_home_and_repairs(owner_a, home_id, 0, 'stale_cascade')->>'status' is distinct from 'conflict'
    or public.reno_delete_home_and_repairs(unknown_owner, home_id, 1, 'wrong_account')->>'status' is distinct from 'conflict' then
    raise exception 'Delete did not protect old, stale, or wrong-account requests';
  end if;
  if not exists (select 1 from public.reno_requests where owner_id = owner_a and id = report_id and deleted_at is null) then
    raise exception 'An unconfirmed cascade partially deleted a repair';
  end if;

  result := public.reno_delete_home_and_repairs(owner_a, home_id, 1, 'confirmed_cascade');
  if result is distinct from expected or public.reno_delete_home_and_repairs(owner_a, home_id, 1, 'confirmed_cascade') is distinct from expected then
    raise exception 'Cascade or its replay returned the wrong tombstones: %', result;
  end if;
  if not exists (
    select 1 from public.reno_properties where owner_id = owner_a and id = home_id and deleted_at is not null
      and data = jsonb_build_object('id', id)
  ) or (select count(*) from public.reno_requests where owner_id = owner_a and id in (draft_id, report_id)
    and deleted_at is not null and data = jsonb_build_object('id', id)) <> 2 then
    raise exception 'Home deletion failed to scrub the property and report payloads';
  end if;
  if not exists (select 1 from public.reno_requests where owner_id = owner_a and id = 'other_repair' and deleted_at is null)
    or not exists (select 1 from public.reno_properties where owner_id = owner_b and id = home_id and deleted_at is null)
    or not exists (select 1 from public.reno_requests where owner_id = owner_b and id = draft_id and deleted_at is null) then
    raise exception 'Home deletion affected an unrelated repair or account';
  end if;
  if public.reno_mutate_record(owner_a, 'request', draft_id, 2, 'late_edit', false, preview)->>'status' is distinct from 'deleted'
    or public.reno_mutate_record(owner_a, 'request', 'late_repair', 0, 'late_create', false,
      preview || '{"id":"late_repair","evidence":{"photos":[],"videos":[]}}'::jsonb)->>'status' is distinct from 'property' then
    raise exception 'A delayed record write restored part of the deleted home';
  end if;
  if public.reno_reserve_media_link(owner_a, draft_id, photo, 60) is distinct from 'not_found'
    or exists (select 1 from public.reno_claim_evidence_cleanup(now() - interval '7 days', 200) claimed where claimed.path = photo) then
    raise exception 'Deleted evidence remained signable or cleanup released a live upload token';
  end if;
  update public.reno_evidence_objects set token_expires_at = now(), cleanup_after = now() where path = photo;
  if not exists (select 1 from public.reno_claim_evidence_cleanup(now() - interval '7 days', 200) claimed where claimed.path = photo) then
    raise exception 'Evidence was not available for cleanup after the upload expired';
  end if;
end;
$$;

rollback;
