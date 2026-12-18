-- SelfieFind database for Supabase (free tier).
-- Run this whole file once in Supabase: SQL Editor > New query > paste > Run.
-- It is safe to run again later (it only creates what is missing and replaces functions).

create extension if not exists vector with schema extensions;
create extension if not exists pgcrypto with schema extensions;

-- ------------------------------------------------------------------------------------------
-- Tables
-- ------------------------------------------------------------------------------------------

-- One row per photographer (filled automatically on sign up).
create table if not exists public.studios (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  name        text not null default '',
  created_at  timestamptz not null default now()
);

create table if not exists public.events (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name             text not null check (length(name) between 1 and 200),
  slug             text not null unique,
  event_date       date,
  drive_url        text,
  drive_folder_id  text,
  pin_hash         text,
  last_synced_at   timestamptz,
  expires_at       timestamptz not null default now() + interval '90 days',
  created_at       timestamptz not null default now()
);
create index if not exists events_owner_idx on public.events (owner_id, created_at desc);

-- Every photo in the Drive folder. This table is also the work queue for face scanning:
-- browsers "claim" a few photos at a time, so several laptops can scan one event together,
-- and closing the tab never loses work.
create table if not exists public.photos (
  id            bigint generated always as identity primary key,
  event_id      uuid not null references public.events (id) on delete cascade,
  drive_id      text not null,
  name          text not null default '',
  md5           text,
  taken_at      timestamptz,
  status        text not null default 'pending' check (status in ('pending', 'processing', 'done', 'failed')),
  attempts      int not null default 0,
  lease_until   timestamptz,
  error         text,
  width         int,
  height        int,
  face_count    int,
  processed_at  timestamptz,
  unique (event_id, drive_id)
);
create index if not exists photos_queue_idx on public.photos (event_id, id) where status in ('pending', 'processing');
create index if not exists photos_event_status_idx on public.photos (event_id, status);
create index if not exists photos_drive_idx on public.photos (drive_id);

-- Face fingerprints (128 numbers each). Stored as 16-bit floats: half the space, same accuracy.
create table if not exists public.faces (
  id         bigint generated always as identity primary key,
  photo_id   bigint not null references public.photos (id) on delete cascade,
  event_id   uuid not null references public.events (id) on delete cascade,
  bbox       real[] not null,
  det_score  real not null,
  embedding  extensions.halfvec(128) not null
);
create index if not exists faces_event_idx on public.faces (event_id);
create index if not exists faces_photo_idx on public.faces (photo_id);

-- Consent log for every guest search. No selfie image or selfie fingerprint is stored.
create table if not exists public.guest_searches (
  id                uuid primary key default gen_random_uuid(),
  event_id          uuid not null references public.events (id) on delete cascade,
  consent_version   text not null,
  ip_hash           text,
  match_count       int not null default 0,
  result_photo_ids  bigint[] not null default '{}',
  created_at        timestamptz not null default now()
);
create index if not exists guest_searches_event_idx on public.guest_searches (event_id, created_at desc);
create index if not exists guest_searches_ip_idx on public.guest_searches (ip_hash, created_at desc);

-- ------------------------------------------------------------------------------------------
-- Security: photographers only ever see their own data. Guests never touch tables directly.
-- ------------------------------------------------------------------------------------------
alter table public.studios enable row level security;
alter table public.events enable row level security;
alter table public.photos enable row level security;
alter table public.faces enable row level security;
alter table public.guest_searches enable row level security;

drop policy if exists studios_own on public.studios;
create policy studios_own on public.studios for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists events_own on public.events;
create policy events_own on public.events for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists photos_own on public.photos;
create policy photos_own on public.photos for select to authenticated
  using (exists (select 1 from public.events e where e.id = event_id and e.owner_id = auth.uid()));

revoke all on public.studios, public.events, public.photos, public.faces, public.guest_searches from anon, authenticated;
grant select, update on public.studios to authenticated;
grant select, update, delete on public.events to authenticated;
grant select on public.photos to authenticated;
grant all on public.studios, public.events, public.photos, public.faces, public.guest_searches to service_role;

-- New user -> studio row (studio name comes from the sign-up form).
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.studios (user_id, name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'studio', ''))
  on conflict (user_id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ------------------------------------------------------------------------------------------
-- Photographer functions (called from the dashboard, always checked against the logged-in user)
-- ------------------------------------------------------------------------------------------
create or replace function public._own_event(p_event uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not exists (select 1 from events where id = p_event and owner_id = auth.uid()) then
    raise exception 'Event not found' using errcode = 'P0002';
  end if;
end $$;

create or replace function public.create_event(p_name text, p_event_date date, p_drive_url text,
                                               p_drive_folder_id text, p_pin text, p_days int default 90)
returns public.events
language plpgsql security definer set search_path = public, extensions as $$
declare
  ev events;
  s text;
  alphabet constant text := 'abcdefghjkmnpqrstuvwxyz23456789';
begin
  if auth.uid() is null then raise exception 'Please log in again'; end if;
  insert into studios (user_id) values (auth.uid()) on conflict do nothing;
  for attempt in 1..10 loop
    s := '';
    for i in 1..8 loop
      s := s || substr(alphabet, 1 + (get_byte(gen_random_bytes(1), 0) % length(alphabet)), 1);
    end loop;
    exit when not exists (select 1 from events where slug = s);
  end loop;
  insert into events (owner_id, name, slug, event_date, drive_url, drive_folder_id, pin_hash, expires_at)
  values (auth.uid(), trim(p_name), s, p_event_date, nullif(trim(p_drive_url), ''), nullif(p_drive_folder_id, ''),
          case when coalesce(trim(p_pin), '') = '' then null else crypt(trim(p_pin), gen_salt('bf')) end,
          now() + make_interval(days => least(greatest(coalesce(p_days, 90), 1), 365)))
  returning * into ev;
  return ev;
end $$;

create or replace function public.set_event_pin(p_event uuid, p_pin text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform _own_event(p_event);
  update events set pin_hash = case when coalesce(trim(p_pin), '') = '' then null
                                    else crypt(trim(p_pin), gen_salt('bf')) end
  where id = p_event;
end $$;

-- Dashboard list / detail with live counts.
create or replace function public.my_events(p_event uuid default null)
returns table (id uuid, name text, slug text, event_date date, drive_url text, drive_folder_id text,
               has_pin boolean, last_synced_at timestamptz, expires_at timestamptz, created_at timestamptz,
               total bigint, done bigint, failed bigint, faces bigint, searches bigint)
language sql stable security definer set search_path = public as $$
  select e.id, e.name, e.slug, e.event_date, e.drive_url, e.drive_folder_id, e.pin_hash is not null,
         e.last_synced_at, e.expires_at, e.created_at,
         (select count(*) from photos p where p.event_id = e.id),
         (select count(*) from photos p where p.event_id = e.id and p.status = 'done'),
         (select count(*) from photos p where p.event_id = e.id and p.status = 'failed'),
         (select coalesce(sum(p.face_count), 0) from photos p where p.event_id = e.id and p.status = 'done'),
         (select count(*) from guest_searches g where g.event_id = e.id)
  from events e
  where e.owner_id = auth.uid() and (p_event is null or e.id = p_event)
  order by e.created_at desc
$$;

-- Add / update photos found in the Drive folder (called in batches while listing).
create or replace function public.add_photos(p_event uuid, p_files jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform _own_event(p_event);
  insert into photos (event_id, drive_id, name, md5, taken_at)
  select p_event, f ->> 'id', left(coalesce(f ->> 'name', ''), 300), f ->> 'md5',
         case when f ->> 'taken_at' ~ '^\d{4}:\d\d:\d\d \d\d:\d\d:\d\d'
              then to_timestamp(left(f ->> 'taken_at', 19), 'YYYY:MM:DD HH24:MI:SS') end
  from jsonb_array_elements(p_files) f
  where coalesce(f ->> 'id', '') <> ''
  on conflict (event_id, drive_id) do update set
    name = excluded.name,
    md5 = excluded.md5,
    status = case when photos.md5 is distinct from excluded.md5 then 'pending' else photos.status end,
    attempts = case when photos.md5 is distinct from excluded.md5 then 0 else photos.attempts end;
  get diagnostics n = row_count;
  return n;
end $$;

-- After a full listing: forget photos that were removed from the Drive folder.
create or replace function public.finish_sync(p_event uuid, p_drive_ids text[]) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform _own_event(p_event);
  delete from photos where event_id = p_event and not (drive_id = any (p_drive_ids));
  get diagnostics n = row_count;
  update events set last_synced_at = now() where id = p_event;
  return n;
end $$;

-- Hand the next photos to a scanning browser. A claim expires after 3 minutes, so photos
-- held by a closed tab go back to the queue automatically.
create or replace function public.claim_photos(p_event uuid, p_n int default 8)
returns table (id bigint, drive_id text, attempts int)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  perform _own_event(p_event);
  return query
  update photos p set status = 'processing', attempts = p.attempts + 1,
         lease_until = now() + interval '3 minutes'
  where p.id in (
    select q.id from photos q
    where q.event_id = p_event and q.status in ('pending', 'processing')
      and (q.lease_until is null or q.lease_until < now())
    order by q.id
    limit least(greatest(p_n, 1), 50)
    for update skip locked)
  returning p.id, p.drive_id, p.attempts;
end $$;

-- Save the faces found in one photo. p_faces = [{"bbox":[x,y,w,h], "score":0.9, "emb":[128 numbers]}]
create or replace function public.save_photo(p_photo bigint, p_width int, p_height int, p_faces jsonb)
returns void
language plpgsql security definer set search_path = public, extensions as $$
declare ev uuid;
begin
  select event_id into ev from photos where id = p_photo;
  if ev is null then return; end if;  -- photo was removed from Drive meanwhile
  perform _own_event(ev);
  delete from faces where photo_id = p_photo;
  insert into faces (photo_id, event_id, bbox, det_score, embedding)
  select p_photo, ev,
         array(select jsonb_array_elements_text(f -> 'bbox')::real),
         (f ->> 'score')::real,
         (f ->> 'emb')::halfvec(128)
  from jsonb_array_elements(coalesce(p_faces, '[]'::jsonb)) f;
  update photos set status = 'done', lease_until = null, error = null, width = p_width, height = p_height,
         face_count = jsonb_array_length(coalesce(p_faces, '[]'::jsonb)), processed_at = now()
  where id = p_photo;
end $$;

create or replace function public.fail_photo(p_photo bigint, p_error text) returns void
language plpgsql security definer set search_path = public as $$
declare ev uuid;
begin
  select event_id into ev from photos where id = p_photo;
  if ev is null then return; end if;
  perform _own_event(ev);
  update photos set
    status = case when attempts >= 4 then 'failed' else 'pending' end,
    error = left(p_error, 300),
    lease_until = case when attempts >= 4 then null else now() + make_interval(secs => 20 * attempts) end
  where id = p_photo;
end $$;

create or replace function public.retry_failed(p_event uuid) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform _own_event(p_event);
  update photos set status = 'pending', attempts = 0, lease_until = null, error = null
  where event_id = p_event and status = 'failed';
  get diagnostics n = row_count;
  return n;
end $$;

-- ------------------------------------------------------------------------------------------
-- Guest functions
-- ------------------------------------------------------------------------------------------

-- Public event card (name, studio, progress). Safe for anyone with the link.
create or replace function public.public_event(p_slug text)
returns table (name text, studio text, event_date date, needs_pin boolean, indexed bigint, total bigint)
language sql stable security definer set search_path = public as $$
  select e.name, coalesce(s.name, ''), e.event_date, e.pin_hash is not null,
         (select count(*) from photos p where p.event_id = e.id and p.status = 'done'),
         (select count(*) from photos p where p.event_id = e.id)
  from events e left join studios s on s.user_id = e.owner_id
  where e.slug = p_slug and e.expires_at > now()
$$;

-- Selfie fingerprint -> matching photos, within one event only.
-- Exact search (no approximate index), so it never misses a photo. Includes "query expansion":
-- the selfie is averaged with its strongest matches and searched again, which finds side-profile
-- and low-light photos that a phone selfie alone misses.
create or replace function public.search_faces(p_event uuid, p_emb extensions.halfvec,
    p_threshold real default 0.40, p_strong real default 0.55, p_floor real default 0.30,
    p_limit int default 1000)
returns table (photo_id bigint, score real)
language plpgsql stable security definer set search_path = public, extensions as $$
#variable_conflict use_column
declare
  centroid halfvec;
  n_strong int;
begin
  select count(*), l2_normalize(sum(t.v) + p_emb::vector)::halfvec
  into n_strong, centroid
  from (select f.embedding::vector as v from faces f
        where f.event_id = p_event and (f.embedding <=> p_emb) < 1 - p_strong
        order by f.embedding <=> p_emb limit 20) t;

  return query
  with direct as (
    select f.photo_id, max(1 - (f.embedding <=> p_emb)) as sim
    from faces f
    where f.event_id = p_event and (f.embedding <=> p_emb) < 1 - p_threshold
    group by f.photo_id
  ), expanded as (
    select f.photo_id, max(1 - (f.embedding <=> centroid)) as sim
    from faces f
    where n_strong >= 2 and f.event_id = p_event and (f.embedding <=> centroid) < 1 - p_threshold
      and f.photo_id not in (select d.photo_id from direct d)
    group by f.photo_id
  ), expanded_scored as (
    select e.photo_id, least(e.sim, x.direct + 0.1) as sim
    from expanded e
    cross join lateral (select max(1 - (g.embedding <=> p_emb)) as direct
                        from faces g where g.photo_id = e.photo_id) x
    where x.direct >= p_floor
  )
  select u.photo_id, u.sim::real
  from (select * from direct union all select * from expanded_scored) u
  order by u.sim desc
  limit p_limit;
end $$;

-- Called only by the website's server (secret key): checks PIN, rate limit, logs consent.
create or replace function public.guest_search(p_slug text, p_pin text, p_emb text, p_ip_hash text,
                                               p_consent_version text, p_rate_limit int default 20)
returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare
  ev events;
  res jsonb;
  ids bigint[];
  sid uuid;
begin
  select * into ev from events where slug = p_slug and expires_at > now();
  if ev.id is null then
    return jsonb_build_object('error', 'not_found');
  end if;
  if ev.pin_hash is not null and (p_pin is null or crypt(trim(p_pin), ev.pin_hash) <> ev.pin_hash) then
    return jsonb_build_object('error', 'bad_pin');
  end if;
  if p_ip_hash is not null and (select count(*) from guest_searches
      where ip_hash = p_ip_hash and created_at > now() - interval '10 minutes') >= p_rate_limit then
    return jsonb_build_object('error', 'rate_limited');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'drive_id', p.drive_id, 'name', p.name, 'score', round(m.score::numeric, 3),
           'width', p.width, 'height', p.height) order by m.score desc), '[]'::jsonb),
         coalesce(array_agg(p.id order by m.score desc), '{}')
  into res, ids
  from search_faces(ev.id, p_emb::halfvec(128)) m
  join photos p on p.id = m.photo_id;

  insert into guest_searches (event_id, consent_version, ip_hash, match_count, result_photo_ids)
  values (ev.id, p_consent_version, p_ip_hash, coalesce(array_length(ids, 1), 0), ids)
  returning id into sid;

  return jsonb_build_object('search_id', sid, 'photos', res);
end $$;

-- Used by the image proxy: only photos that belong to a live event may be fetched.
create or replace function public.photo_is_public(p_drive_id text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from photos p join events e on e.id = p.event_id
                 where p.drive_id = p_drive_id and e.expires_at > now())
$$;

-- ------------------------------------------------------------------------------------------
-- Who may call what
-- ------------------------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.create_event(text, date, text, text, text, int) to authenticated;
grant execute on function public.set_event_pin(uuid, text) to authenticated;
grant execute on function public.my_events(uuid) to authenticated;
grant execute on function public.add_photos(uuid, jsonb) to authenticated;
grant execute on function public.finish_sync(uuid, text[]) to authenticated;
grant execute on function public.claim_photos(uuid, int) to authenticated;
grant execute on function public.save_photo(bigint, int, int, jsonb) to authenticated;
grant execute on function public.fail_photo(bigint, text) to authenticated;
grant execute on function public.retry_failed(uuid) to authenticated;
grant execute on function public._own_event(uuid) to authenticated;
grant execute on function public.public_event(text) to anon, authenticated;
grant execute on all functions in schema public to service_role;

-- ------------------------------------------------------------------------------------------
-- Auto-delete expired events (and all their face data) every night. Needs pg_cron, which
-- Supabase includes; if it cannot be enabled the rest of the setup still works.
-- ------------------------------------------------------------------------------------------
do $$
begin
  create extension if not exists pg_cron;
  perform cron.unschedule(jobid) from cron.job where jobname = 'selfiefind-expire';
  perform cron.schedule('selfiefind-expire', '17 3 * * *',
    $job$ delete from public.events where expires_at < now() $job$);
exception when others then
  raise notice 'pg_cron not available (%). Expired events will not be auto-deleted.', sqlerrm;
end $$;
