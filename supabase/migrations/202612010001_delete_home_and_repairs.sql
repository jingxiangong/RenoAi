-- Cascade only through the explicit, owner-scoped delete route. Legacy
-- single-record mutations still reject deleting a home with active repairs.
create function public.reno_delete_home_and_repairs(
  p_owner_id text, p_id text, p_base_revision integer, p_mutation_id text
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_revision integer;
  v_deleted_at timestamptz;
  v_mutation_id text;
  v_deleted_repairs jsonb := '[]'::jsonb;
  v_result jsonb;
begin
  -- This is the same lock used by repair creation, upload grants, and cleanup.
  perform pg_catalog.pg_advisory_xact_lock(84350913);
  select h.revision, h.deleted_at, h.mutation_id into v_revision, v_deleted_at, v_mutation_id
    from public.reno_properties h
    where h.owner_id = p_owner_id and h.id = p_id for update;

  if not found then
    v_result := public.reno_mutate_record(p_owner_id, 'property', p_id, p_base_revision, p_mutation_id, true);
    if v_result->>'status' = 'ok' then
      return v_result || jsonb_build_object('deletedRepairs', v_deleted_repairs);
    end if;
    return v_result;
  end if;

  if v_deleted_at is not null then
    if v_mutation_id = p_mutation_id then
      select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'revision', r.revision) order by r.id), '[]'::jsonb)
        into v_deleted_repairs
        from public.reno_requests r
        where r.owner_id = p_owner_id and r.mutation_id = p_mutation_id and r.deleted_at = v_deleted_at;
    end if;
    return jsonb_build_object('status', 'ok', 'revision', v_revision, 'deletedRepairs', v_deleted_repairs);
  end if;

  if v_revision is distinct from p_base_revision then
    return jsonb_build_object('status', 'conflict');
  end if;

  v_deleted_at := pg_catalog.clock_timestamp();
  -- Scrub the same private payloads as individual deletion. Storage inventory
  -- still tracks evidence for retryable removal after any upload tokens expire.
  with removed as (
    update public.reno_requests r set
      data = jsonb_build_object('id', r.id),
      deleted_at = v_deleted_at,
      updated_at = v_deleted_at,
      revision = r.revision + 1,
      mutation_id = p_mutation_id
    where r.owner_id = p_owner_id and r.deleted_at is null and r.data->>'property_id' = p_id
    returning r.id, r.revision
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'revision', revision) order by id), '[]'::jsonb)
    into v_deleted_repairs from removed;

  update public.reno_properties h set
    data = jsonb_build_object('id', h.id),
    deleted_at = v_deleted_at,
    updated_at = v_deleted_at,
    revision = h.revision + 1,
    mutation_id = p_mutation_id
  where h.owner_id = p_owner_id and h.id = p_id;
  return jsonb_build_object('status', 'ok', 'revision', v_revision + 1, 'deletedRepairs', v_deleted_repairs);
end;
$$;

revoke all on function public.reno_delete_home_and_repairs(text, text, integer, text) from public, anon, authenticated;
grant execute on function public.reno_delete_home_and_repairs(text, text, integer, text) to service_role;

create or replace function public.reno_release_schema_version()
returns text
language sql
stable
set search_path = ''
as $$ select '202612010001'::text $$;
