\set ON_ERROR_STOP on
begin;
set local role service_role;

do $$
declare
  owner_a text := md5(random()::text) || md5(clock_timestamp()::text);
  owner_b text := md5(random()::text) || md5(clock_timestamp()::text);
  request_id text := 'beta_test_request';
  home_id text := 'beta_test_home';
  home_data jsonb := jsonb_build_object(
    'id', home_id, 'user_id', 'user_local', 'name', 'Test home', 'home_type', 'HDB',
    'address', jsonb_build_object('postal_code', '', 'address_line', 'Test area'),
    'created_at', '2026-11-29T00:00:00.000Z'
  );
  request_data jsonb := jsonb_build_object(
    'id', request_id, 'property_id', home_id, 'description', 'The bedroom door rubs the floor.',
    'status', 'analysing', 'analysis_stage', 'extract', 'schema_version', 1,
    'created_at', '2026-11-29T00:00:00.000Z',
    'evidence', jsonb_build_object('photos', '[]'::jsonb, 'videos', '[]'::jsonb)
  );
  result jsonb;
  seeded_brief jsonb := '{"request_id":"beta_test_request","property_id":"beta_test_home","property":"HDB","location":"Bedroom","affected_item":"Door","observed_problem":"Door rubs floor","customer_goal":"Repair","dynamic_details":{"source":"server"}}';
begin
  result := public.reno_mutate_record(owner_a, 'property', home_id, 0, 'create_home', false, home_data);
  if result->>'status' is distinct from 'ok' or result->>'revision' is distinct from '1' then
    raise exception 'Home creation failed: %', result;
  end if;

  result := public.reno_mutate_record(owner_b, 'request', request_id, 0, 'bad_create', false, request_data);
  if result->>'status' is distinct from 'property' then
    raise exception 'Another account linked the first account home: %', result;
  end if;

  result := public.reno_mutate_record(owner_a, 'request', request_id, 0, 'create_request', false, request_data);
  if result->>'status' is distinct from 'ok' or result->>'revision' is distinct from '1' then
    raise exception 'Repair creation failed: %', result;
  end if;
  result := public.reno_mutate_record(owner_a, 'request', request_id, 0, 'create_request', false, request_data);
  if result->>'status' is distinct from 'ok' or result->>'revision' is distinct from '1' then
    raise exception 'Duplicate mutation advanced revision: %', result;
  end if;
  result := public.reno_mutate_record(owner_a, 'request', request_id, 0, 'stale_write', false, request_data);
  if result->>'status' is distinct from 'conflict' then
    raise exception 'Stale write did not conflict: %', result;
  end if;

  result := public.reno_mutate_record(owner_b, 'request', request_id, 1, 'wrong_owner_delete', true);
  if result->>'status' is distinct from 'conflict' then
    raise exception 'Another account deleted the first account repair: %', result;
  end if;
  result := public.reno_mutate_record(owner_a, 'property', home_id, 1, 'delete_linked_home', true);
  if result->>'status' is distinct from 'property_in_use' then
    raise exception 'Linked home deletion was accepted: %', result;
  end if;

  update public.reno_requests
    set data = request_data || jsonb_build_object(
      'analysis_stage', 'review', 'status', 'review', 'analysis_source', 'live', 'brief_version', 1,
      'analysis', jsonb_build_object('problem_brief', seeded_brief, 'is_complete', true, 'missing_questions', '[]'::jsonb)
    ), revision = 2, mutation_id = null
    where owner_id = owner_a and id = request_id;
  result := public.reno_mutate_record(owner_a, 'request', request_id, 2, 'edit_brief', false,
    request_data || jsonb_build_object(
      'analysis_stage', 'final', 'status', 'ready', 'analysis_source', 'demo', 'brief_version', 999,
      'analysis', jsonb_build_object('problem_brief', seeded_brief || '{"affected_item":"Edited door","dynamic_details":{"source":"forged"}}'::jsonb),
      'confirmation', '{"confirmed":true}'::jsonb, 'project', '{"source":"live"}'::jsonb
    )
  );
  if result->>'status' is distinct from 'ok' or result->>'revision' is distinct from '3'
     or result#>>'{data,status}' is distinct from 'review' or result#>>'{data,analysis_stage}' is distinct from 'review'
     or result#>>'{data,analysis_source}' is distinct from 'live' or result#>>'{data,brief_version}' is distinct from '2'
     or result#>>'{data,analysis,problem_brief,affected_item}' is distinct from 'Edited door'
     or result#>>'{data,analysis,problem_brief,dynamic_details,source}' is distinct from 'server'
     or (result->'data') ?| array['confirmation', 'project'] then
    raise exception 'Client mutation overrode server-managed analysis fields: %', result;
  end if;

  result := public.reno_mutate_record(owner_a, 'request', request_id, 3, 'delete_request', true);
  if result->>'status' is distinct from 'ok' or result->>'revision' is distinct from '4' then
    raise exception 'Repair deletion failed: %', result;
  end if;
  result := public.reno_mutate_record(owner_a, 'request', request_id, 3, 'late_save', false, request_data);
  if result->>'status' is distinct from 'deleted' then
    raise exception 'Late save did not see the repair tombstone: %', result;
  end if;
  if not exists (
    select 1 from public.reno_requests where owner_id = owner_a and id = request_id
      and deleted_at is not null and data = jsonb_build_object('id', request_id)
  ) then
    raise exception 'Repair deletion retained private payload or removed the tombstone';
  end if;

  result := public.reno_mutate_record(owner_a, 'property', 'future_home', 0, 'delete_first', true);
  if result->>'status' is distinct from 'ok' then
    raise exception 'Deletion of a previously unsynchronized ID failed: %', result;
  end if;
  result := public.reno_mutate_record(owner_a, 'property', 'future_home', 0, 'late_create', false,
    home_data || '{"id":"future_home"}'::jsonb);
  if result->>'status' is distinct from 'deleted' then
    raise exception 'Late create restored a deleted ID: %', result;
  end if;

  result := public.reno_mutate_record(owner_a, 'property', home_id, 1, 'delete_empty_home', true);
  if result->>'status' is distinct from 'ok' then
    raise exception 'Unlinked home could not be deleted: %', result;
  end if;
end;
$$;

rollback;
