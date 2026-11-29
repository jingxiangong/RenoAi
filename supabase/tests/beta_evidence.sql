-- Run against a disposable database after all migrations. Changes roll back.
\set ON_ERROR_STOP on
begin;

insert into public.reno_properties (owner_id, id, data)
values (repeat('a', 64), 'beta_evidence_house', '{"id":"beta_evidence_house"}');
insert into public.reno_requests (owner_id, id, data)
values (repeat('a', 64), 'beta_evidence_request', '{"id":"beta_evidence_request","property_id":"beta_evidence_house","status":"draft","evidence":{"photos":[],"videos":[]}}');
insert into public.reno_qwen_calls (usage_day, account_id, request_id, stage)
values (current_date, repeat('b', 64), 'beta_evidence_request', 'extract');

do $$
declare
  owner_key text := repeat('a', 64);
  request_key text := 'beta_evidence_legacy';
  old_path text := owner_key || '/' || request_key || '/00000000-0000-0000-0000-000000000001.mp4';
  old_url text := 'https://storage.invalid/storage/v1/object/sign/repair-evidence/' || old_path || '?token=legacy';
  cleaned jsonb;
begin
  insert into public.reno_evidence_objects (path, owner_id, request_id, bytes, state)
  values (old_path, owner_key, request_key, 16, 'legacy');
  cleaned := public.reno_normalize_legacy_evidence(owner_key, request_key,
    jsonb_build_object('videos', jsonb_build_array(jsonb_build_object('storage_url', old_url))));
  if cleaned #>> '{videos,0,storage_path}' is distinct from old_path or cleaned #> '{videos,0}' ? 'storage_url' then
    raise exception 'Legacy video path or signed URL normalization is incorrect: %', cleaned;
  end if;
  cleaned := public.reno_normalize_legacy_evidence(repeat('d', 64), request_key,
    jsonb_build_object('videos', jsonb_build_array(jsonb_build_object('storage_url', old_url))));
  if cleaned #> '{videos,0}' ?| array['storage_path', 'storage_url'] then
    raise exception 'Another owner adopted a legacy video path';
  end if;
end;
$$;

set local role service_role;
do $$
declare
  owner_key text := repeat('a', 64);
  quota_key text := repeat('b', 64);
  account_key text := repeat('c', 64);
  second_key text := repeat('d', 64);
  request_key text := 'beta_evidence_request';
  first_path text := owner_key || '/' || request_key || '/00000000-0000-0000-0000-000000000001.jpg';
  second_path text := owner_key || '/' || request_key || '/00000000-0000-0000-0000-000000000002.png';
  third_path text := owner_key || '/' || request_key || '/00000000-0000-0000-0000-000000000003.webp';
  path_from_other text := second_key || '/' || request_key || '/00000000-0000-0000-0000-000000000001.jpg';
  quota_bytes bigint := 5242880;
  answer text;
  approved jsonb;
  linked jsonb;
begin
  if not exists (select 1 from public.reno_resolve_account(account_key, owner_key, quota_key) a
      where a.owner_id = owner_key and a.quota_id = quota_key) then
    raise exception 'Legacy account data and quota could not be claimed';
  end if;
  if not exists (select 1 from public.reno_resolve_account(account_key, repeat('e', 64), null) a
      where a.owner_id = owner_key and a.quota_id = quota_key) then
    raise exception 'Mapped account changed after secret or email rotation';
  end if;
  if not exists (select 1 from public.reno_resolve_account(second_key, owner_key, quota_key) a
      where a.owner_id = second_key and a.quota_id = second_key) then
    raise exception 'Another account reused a claimed legacy identity';
  end if;

  answer := public.reno_reserve_evidence(second_key, request_key, path_from_other, 'image/jpeg', 16, 50 * quota_bytes, 200 * quota_bytes);
  if answer <> 'not_found' then raise exception 'Unowned draft reserved evidence: %', answer; end if;

  answer := public.reno_reserve_evidence(owner_key, request_key, first_path, 'image/jpeg', 16, 50 * quota_bytes, 200 * quota_bytes);
  if answer <> 'allowed' then raise exception 'Owned draft could not reserve a photo: %', answer; end if;
  if public.reno_complete_evidence(owner_key, request_key, first_path, 17) then
    raise exception 'Byte mismatch finalized successfully';
  end if;
  if not public.reno_complete_evidence(owner_key, request_key, first_path, 16) then
    raise exception 'Known reservation could not finalize';
  end if;
  answer := public.reno_reserve_evidence(owner_key, request_key, second_path, 'image/png', 16, quota_bytes, 200 * quota_bytes);
  if answer <> 'account_limit' then raise exception 'Signed token was undercounted: %', answer; end if;

  linked := jsonb_build_object('evidence', jsonb_build_object('photos',
    jsonb_build_array(jsonb_build_object('storage_path', first_path)), 'videos', '[]'::jsonb));
  if not public.reno_evidence_paths_allowed(owner_key, request_key, linked) then
    raise exception 'Verified upload was disallowed';
  end if;
  if public.reno_evidence_paths_allowed(owner_key, request_key, jsonb_build_object('evidence',
      jsonb_build_object('photos', '[]'::jsonb, 'videos', jsonb_build_array(jsonb_build_object('storage_path', first_path))))) then
    raise exception 'New video reference was allowed';
  end if;
  approved := public.reno_mutate_record(owner_key, 'request', request_key, 1, 'beta_evidence_save', false,
    linked || '{"id":"beta_evidence_request","property_id":"beta_evidence_house","status":"draft","analysis_stage":"extract"}'::jsonb);
  if approved->>'status' <> 'ok' then raise exception 'Service CAS did not attach approved evidence: %', approved; end if;

  answer := public.reno_reserve_evidence(owner_key, request_key, second_path, 'image/png', 16, 50 * quota_bytes, 200 * quota_bytes);
  if answer <> 'allowed' then raise exception 'Second photo could not be reserved: %', answer; end if;
  answer := public.reno_reserve_evidence(owner_key, request_key, third_path, 'image/webp', 16, 50 * quota_bytes, 200 * quota_bytes);
  if answer <> 'photo_limit' then raise exception 'More than two photo slots were reserved: %', answer; end if;
  perform public.reno_cancel_evidence(owner_key, request_key, array[first_path, second_path]);
  if (select state from public.reno_evidence_objects where path = first_path) <> 'ready'
    or (select state from public.reno_evidence_objects where path = second_path) <> 'cancelled' then
    raise exception 'Cancellation removed linked media or failed to cancel the partial upload';
  end if;
  if exists (select 1 from public.reno_claim_evidence_cleanup(now() - interval '7 days', 200) c where c.path = second_path) then
    raise exception 'Cleanup released an unexpired signed write URL';
  end if;
  update public.reno_evidence_objects set token_expires_at = now(), cleanup_after = now() where path = second_path;
  if not exists (select 1 from public.reno_claim_evidence_cleanup(now() - interval '7 days', 200) c where c.path = second_path) then
    raise exception 'Cleanup did not claim the expired cancelled upload';
  end if;
  if exists (select 1 from public.reno_claim_evidence_cleanup(now() - interval '7 days', 200) c where c.path = second_path) then
    raise exception 'Active cleanup lease was claimed twice';
  end if;
  update public.reno_evidence_objects set cleanup_after = now() where path = second_path;
  if not exists (select 1 from public.reno_claim_evidence_cleanup(now() - interval '7 days', 200) c
      where c.path = second_path and c.cleanup_attempts = 2) then
    raise exception 'A failed storage delete was lost and could not be retried';
  end if;

  update public.reno_requests set updated_at = now() - interval '8 days' where owner_id = owner_key and id = request_key;
  update public.reno_evidence_objects set token_expires_at = now(), cleanup_after = now() where path = first_path;
  if not exists (select 1 from public.reno_claim_evidence_cleanup(now() - interval '7 days', 200) c where c.path = first_path) then
    raise exception 'Retention did not queue the linked photo after request expiry';
  end if;
  if not exists (select 1 from public.reno_requests where owner_id = owner_key and id = request_key
      and deleted_at is not null and data = jsonb_build_object('id', request_key)) then
    raise exception 'Retention failed to scrub the request and preserve its tombstone';
  end if;
end;
$$;

reset role;
do $$
begin
  if not exists (select 1 from public.reno_qwen_calls where account_id = repeat('b', 64) and request_id = 'beta_evidence_request') then
    raise exception 'Retention removed a previous quota reservation';
  end if;
end;
$$;
rollback;
