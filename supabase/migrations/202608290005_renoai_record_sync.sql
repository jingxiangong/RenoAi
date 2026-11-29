-- Keep versioned tombstones so a delayed browser save cannot recreate deleted records.
alter table public.reno_requests
  add column if not exists revision integer not null default 1,
  add column if not exists deleted_at timestamptz,
  add column if not exists mutation_id text;
alter table public.reno_properties
  add column if not exists revision integer not null default 1,
  add column if not exists deleted_at timestamptz,
  add column if not exists mutation_id text;

create index if not exists reno_requests_active_property
  on public.reno_requests (owner_id, (data->>'property_id')) where deleted_at is null;

create or replace function public.reno_mutate_record(
  p_owner_id text,
  p_kind text,
  p_id text,
  p_base_revision integer,
  p_mutation_id text,
  p_delete boolean,
  p_data jsonb default null
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_table text;
  v_old jsonb;
  v_new jsonb;
  v_revision integer;
  v_deleted_at timestamptz;
  v_mutation_id text;
  v_stage text;
  v_brief jsonb;
  v_edited_brief jsonb;
  v_property jsonb;
  v_managed_fields text[] := array[
    'revision', 'analysis', 'analysis_source', 'project', 'confirmation', 'brief_version',
    'clarification_history'
  ];
begin
  if p_kind = 'property' then
    v_table := 'reno_properties';
  elsif p_kind = 'request' then
    v_table := 'reno_requests';
  else
    return jsonb_build_object('status', 'invalid');
  end if;

  -- Match the lock order used by uploads and retention cleanup.
  perform pg_advisory_xact_lock(84350913);
  execute format('select data, revision, deleted_at, mutation_id from public.%I where owner_id = $1 and id = $2 for update', v_table)
    into v_old, v_revision, v_deleted_at, v_mutation_id using p_owner_id, p_id;

  if v_deleted_at is not null then
    return jsonb_build_object('status', case when p_delete then 'ok' else 'deleted' end, 'revision', v_revision);
  end if;
  if v_mutation_id = p_mutation_id then
    return jsonb_build_object('status', 'ok', 'revision', v_revision, 'data', v_old);
  end if;
  if coalesce(v_revision, 0) <> p_base_revision then
    return jsonb_build_object('status', 'conflict');
  end if;

  if p_delete then
    if v_revision is null then
      execute format(
        'insert into public.%I (owner_id, id, data, deleted_at, mutation_id)
         values ($1, $2, jsonb_build_object(''id'', $2), now(), $3)',
        v_table
      ) using p_owner_id, p_id, p_mutation_id;
      return jsonb_build_object('status', 'ok', 'revision', 1);
    end if;
    if p_kind = 'property' and exists (
      select 1 from public.reno_requests r
      where r.owner_id = p_owner_id and r.deleted_at is null and r.data->>'property_id' = p_id
    ) then
      return jsonb_build_object('status', 'property_in_use');
    end if;
    execute format(
      'update public.%I set data = jsonb_build_object(''id'', $2), deleted_at = now(),
       revision = revision + 1, mutation_id = $3, updated_at = now() where owner_id = $1 and id = $2',
      v_table
    ) using p_owner_id, p_id, p_mutation_id;
    return jsonb_build_object('status', 'ok', 'revision', v_revision + 1);
  end if;

  if p_data is null or (p_data->>'id') is distinct from p_id then
    return jsonb_build_object('status', 'invalid');
  end if;

  if p_kind = 'property' then
    v_new := (p_data - 'revision') || jsonb_build_object('user_id', p_owner_id);
  else
    if not public.reno_evidence_paths_allowed(p_owner_id, p_id, p_data) then
      return jsonb_build_object('status', 'evidence');
    end if;
    v_new := p_data - v_managed_fields;
    if v_old is null then
      select p.data into v_property
        from public.reno_properties p
        where p.owner_id = p_owner_id and p.id = p_data->>'property_id' and p.deleted_at is null;
      if v_property is null then
        return jsonb_build_object('status', 'property');
      end if;
      if (p_data->>'status') not in ('draft', 'analysing')
         or (p_data->>'analysis_stage') is distinct from 'extract'
         or p_data ?| array['analysis', 'analysis_source', 'project', 'confirmation'] then
        return jsonb_build_object('status', 'invalid');
      end if;
    else
      if (p_data->>'property_id') is distinct from (v_old->>'property_id')
         or (p_data->>'created_at') is distinct from (v_old->>'created_at') then
        return jsonb_build_object('status', 'invalid');
      end if;
      v_stage := coalesce(v_old->>'analysis_stage', case
        when v_old->>'status' = 'ready' then 'complete'
        when v_old->>'status' = 'collecting_info' then 'clarify'
        when v_old ? 'analysis' then 'review'
        else 'extract'
      end);
      v_new := jsonb_set(v_new, '{analysis_stage}', to_jsonb(v_stage));
      v_new := v_new || coalesce((
        select jsonb_object_agg(k, v_old->k)
        from unnest(v_managed_fields) as k
        where k <> 'revision' and v_old ? k
      ), '{}'::jsonb);
      if v_stage = 'extract' then
        if (p_data->>'status') not in ('draft', 'analysing') then
          return jsonb_build_object('status', 'invalid');
        end if;
      else
        v_new := (
          v_new - array['status', 'description', 'category_hint', 'evidence']
        ) || jsonb_build_object(
          'status', case when v_stage = 'review' then 'review' else v_old->>'status' end,
          'description', v_old->'description',
          'evidence', v_old->'evidence'
        );
        if v_old ? 'category_hint' then
          v_new := v_new || jsonb_build_object('category_hint', v_old->'category_hint');
        end if;
        if v_stage in ('clarify', 'review', 'final') then
          v_brief := v_old#>'{analysis,problem_brief}';
          if v_brief is not null and p_data#>'{analysis,problem_brief}' is not null then
            v_edited_brief := v_brief - array['location', 'affected_item', 'observed_problem', 'duration', 'condition', 'customer_goal'];
            v_edited_brief := v_edited_brief || jsonb_strip_nulls(jsonb_build_object(
              'location', p_data#>'{analysis,problem_brief,location}',
              'affected_item', p_data#>'{analysis,problem_brief,affected_item}',
              'observed_problem', p_data#>'{analysis,problem_brief,observed_problem}',
              'duration', p_data#>'{analysis,problem_brief,duration}',
              'condition', p_data#>'{analysis,problem_brief,condition}',
              'customer_goal', p_data#>'{analysis,problem_brief,customer_goal}'
            ));
            if v_edited_brief is distinct from v_brief then
              v_new := jsonb_set(v_new, '{analysis,problem_brief}', v_edited_brief);
              v_new := (v_new - 'confirmation') || jsonb_build_object(
                'brief_version', coalesce((v_old->>'brief_version')::integer, 1) + 1,
                'analysis_stage', 'review', 'status', 'review'
              );
            end if;
          end if;
        end if;
      end if;
    end if;
  end if;

  if v_revision is null then
    execute format(
      'insert into public.%I (owner_id, id, data, mutation_id) values ($1, $2, $3, $4)', v_table
    ) using p_owner_id, p_id, v_new, p_mutation_id;
  else
    execute format(
      'update public.%I set data = $3, revision = revision + 1, mutation_id = $4, updated_at = now()
       where owner_id = $1 and id = $2', v_table
    ) using p_owner_id, p_id, v_new, p_mutation_id;
  end if;
  return jsonb_build_object('status', 'ok', 'revision', coalesce(v_revision, 0) + 1, 'data', v_new);
end;
$$;

revoke all on function public.reno_mutate_record(text, text, text, integer, text, boolean, jsonb)
  from public, anon, authenticated;
grant execute on function public.reno_mutate_record(text, text, text, integer, text, boolean, jsonb)
  to service_role;
