-- Bound browser-facing media signing independently of upload and AI reservations.
create table public.reno_media_link_windows (
  owner_id text primary key,
  expires_at timestamptz not null,
  requests integer not null check (requests > 0)
);
create index reno_media_link_windows_expiry_idx on public.reno_media_link_windows (expires_at);
alter table public.reno_media_link_windows enable row level security;
revoke all on table public.reno_media_link_windows from public, anon, authenticated;
grant select on table public.reno_media_link_windows to service_role;

create function public.reno_reserve_media_link(
  p_owner_id text, p_request_id text, p_path text, p_per_minute_limit integer
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
begin
  if coalesce(p_per_minute_limit, 0) < 1 or p_per_minute_limit > 10000 then
    raise exception 'Invalid media signing rate limit';
  end if;
  if not public.reno_owned_media_path(p_owner_id, p_request_id, p_path)
    or not exists (
      select 1 from public.reno_requests r
      where r.owner_id = p_owner_id and r.id = p_request_id and r.deleted_at is null
      and (public.reno_data_has_media(r.data, 'photos', p_path) or public.reno_data_has_media(r.data, 'videos', p_path))
    ) then
    return 'not_found';
  end if;

  insert into public.reno_media_link_windows as w (owner_id, expires_at, requests)
  values (p_owner_id, v_now + interval '1 minute', 1)
  on conflict (owner_id) do update
  set expires_at = case when w.expires_at <= v_now then excluded.expires_at else w.expires_at end,
      requests = case when w.expires_at <= v_now then 1 else w.requests + 1 end
  where w.expires_at <= v_now or w.requests < p_per_minute_limit;
  if not found then return 'rate_limit'; end if;
  return 'allowed';
end;
$$;

create function public.reno_prune_media_link_windows(p_limit integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_removed integer;
begin
  if p_limit is null or p_limit not between 1 and 200 then
    raise exception 'Invalid media cleanup batch size';
  end if;
  with expired as (
    select owner_id from public.reno_media_link_windows
    where expires_at <= pg_catalog.clock_timestamp()
    order by expires_at limit p_limit for update skip locked
  )
  delete from public.reno_media_link_windows w using expired e where w.owner_id = e.owner_id;
  get diagnostics v_removed = row_count;
  return v_removed;
end;
$$;

revoke all on function public.reno_reserve_media_link(text, text, text, integer) from public, anon, authenticated;
revoke all on function public.reno_prune_media_link_windows(integer) from public, anon, authenticated;
grant execute on function public.reno_reserve_media_link(text, text, text, integer) to service_role;
grant execute on function public.reno_prune_media_link_windows(integer) to service_role;
