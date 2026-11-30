\set ON_ERROR_STOP on
begin read only;

do $$
declare
  private_table regclass;
  private_function regprocedure;
  client_role text;
  privileges text[] := array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
  privilege_name text;
  evidence_bucket storage.buckets%rowtype;
begin
  foreach private_table in array array[
    'public.reno_properties'::regclass,
    'public.reno_requests'::regclass,
    'public.reno_accounts'::regclass,
    'public.reno_evidence_objects'::regclass,
    'public.reno_evidence_daily_usage'::regclass,
    'public.reno_account_data_windows'::regclass,
    'public.reno_qwen_calls'::regclass,
    'public.reno_repair_operations'::regclass,
    'public.reno_media_link_windows'::regclass,
    'public.reno_ai_status_windows'::regclass
  ] loop
    if not (select relrowsecurity from pg_class where oid = private_table) then
      raise exception 'RLS is disabled on %', private_table;
    end if;

    foreach client_role in array array['anon', 'authenticated'] loop
      foreach privilege_name in array privileges loop
        if has_table_privilege(client_role, private_table, privilege_name) then
          raise exception '% has % on %', client_role, privilege_name, private_table;
        end if;
      end loop;
    end loop;
  end loop;

  for private_function in
    select p.oid::regprocedure
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and starts_with(p.proname, 'reno_')
  loop
    foreach client_role in array array['anon', 'authenticated'] loop
      if has_function_privilege(client_role, private_function, 'EXECUTE') then
        raise exception '% can execute %', client_role, private_function;
      end if;
    end loop;
  end loop;

  foreach client_role in array array['anon', 'authenticated'] loop
    if not has_table_privilege(client_role, 'public.reno_price_catalog', 'SELECT') then
      raise exception '% cannot read the public price view', client_role;
    end if;
    foreach privilege_name in array privileges[2:7] loop
      if has_table_privilege(client_role, 'public.reno_price_catalog', privilege_name) then
        raise exception '% has % on the public price view', client_role, privilege_name;
      end if;
    end loop;
    if has_table_privilege(client_role, 'public.reno_price_knowledge', 'SELECT') then
      raise exception '% can read the retired catalog directly', client_role;
    end if;
  end loop;

  select * into strict evidence_bucket from storage.buckets where id = 'repair-evidence';
  if evidence_bucket.public is distinct from false
    or evidence_bucket.file_size_limit is distinct from 5242880
    or evidence_bucket.allowed_mime_types is null
    or exists (
      select 1 from unnest(evidence_bucket.allowed_mime_types) as allowed(mime)
      where mime not in ('image/jpeg', 'image/png', 'image/webp')
    )
    or cardinality(evidence_bucket.allowed_mime_types) <> 3
  then
    raise exception 'Evidence bucket is missing the private 5 MiB photo-only rules';
  end if;

  if exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and (policyname in ('RenoAI owner uploads evidence', 'RenoAI owner reads evidence', 'RenoAI owner deletes evidence')
        or coalesce(qual, '') like '%reno_request_owner%'
        or coalesce(with_check, '') like '%reno_request_owner%')
  ) then
    raise exception 'A legacy header-based Storage policy still exists';
  end if;
end;
$$;

rollback;
