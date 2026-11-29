-- Meeting audio (Simon's decision, 2026-11-29: "all meetings, for now"): the audio of every live
-- meeting is saved for 90 days, so the Simon Says team can compare it with the notes.
--
-- * A private storage bucket `meeting-audio`. Objects live at `<org id>/<meeting id>/<seq>.webm`
--   (a Privat meeting's org is the owner's Privat space). Every chunk is a standalone WebM/Opus
--   file of about 30 s. NO policies on storage.objects for this bucket: no signed-in user (not the
--   starter, not an org admin) can read, list, write or delete them. Only the service role does:
--   the upload route (starter-checked, lib/audio/upload.ts) puts them, the internal dashboard
--   (ADMIN_EMAILS only) plays them, and the cleanup removes them.
-- * public.meeting_audio_chunks: one row per chunk (seq, when it started, how long, bytes).
--   RLS on, no policies, no grants to anon or authenticated: service role only.
-- * reserve_audio_chunk(): the next seq for a chunk, idempotent on the browser's chunk id (a
--   retried upload gets the same seq and so the same path). Serialised per meeting.
-- * audio_expired_objects(): names of objects to delete: their meeting is gone (deleted, or its
--   org was), or it ended more than 90 days ago (a meeting stuck live: 90 days after its last chunk). The daily cron removes them through the storage
--   API (SQL can't delete storage objects) and then their rows.
-- * audio_object_names(org, meeting): every object of one meeting (or of one org's folder, meeting
--   null), for the immediate delete on "Radera mötet" and on deleting an org.
-- Strictly additive.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('meeting-audio', 'meeting-audio', false, 2097152, array['audio/webm'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create table public.meeting_audio_chunks (
  meeting_id uuid not null references public.meetings (id) on delete cascade,
  org_id uuid not null,
  seq int not null check (seq >= 0 and seq < 5000),
  chunk_id uuid not null,
  -- Who uploaded it (the starter); for the per-user rate limit. No FK: kept if the account goes.
  uploaded_by uuid not null,
  started_at timestamptz not null,
  duration_ms int not null check (duration_ms >= 0 and duration_ms <= 600000),
  bytes int not null check (bytes > 0),
  uploaded_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (meeting_id, seq),
  unique (meeting_id, chunk_id)
);
create index meeting_audio_chunks_rate_idx on public.meeting_audio_chunks (uploaded_by, created_at);
alter table public.meeting_audio_chunks enable row level security;
revoke all on table public.meeting_audio_chunks from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.meeting_audio_chunks to service_role;

-- Limits, checked under the meeting's lock for a new chunk (a retry of a known chunk id passes):
-- * at most 6 new chunks a minute per uploading user (across meetings): a normal meeting makes 2;
-- * at most 4 h 15 min of audio a meeting (the 4 h meeting cap, lib/limits.ts, plus margin) and
--   at most 70 MB (24 kbit/s × 4 h is 43 MB);
-- * the meeting's audio can't add up to more than the wall-clock time since it started (+1 min).
-- refusal: null (ok), 'rate', 'too_long', 'too_large', 'wall_clock'.
create function public.reserve_audio_chunk(
  p_meeting_id uuid,
  p_user_id uuid,
  p_chunk_id uuid,
  p_started_at timestamptz,
  p_duration_ms int,
  p_bytes int
)
returns table (seq int, org_id uuid, uploaded boolean, refusal text)
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_org uuid;
  v_started timestamptz;
  v_ms bigint;
  v_bytes bigint;
begin
  -- One reservation at a time per meeting: two chunks never take the same seq.
  select m.org_id, m.started_at into v_org, v_started from public.meetings m where m.id = p_meeting_id for update;
  if v_org is null then
    raise exception 'meeting not found' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.meeting_audio_chunks x where x.meeting_id = p_meeting_id and x.chunk_id = p_chunk_id) then
    if (select count(*) from public.meeting_audio_chunks x
        where x.uploaded_by = p_user_id and x.created_at > now() - interval '1 minute') >= 6 then
      return query select null::int, v_org, false, 'rate'::text;
      return;
    end if;
    select coalesce(sum(x.duration_ms), 0), coalesce(sum(x.bytes), 0) into v_ms, v_bytes
    from public.meeting_audio_chunks x where x.meeting_id = p_meeting_id;
    if v_ms + p_duration_ms > (4 * 3600 + 15 * 60) * 1000 then
      return query select null::int, v_org, false, 'too_long'::text;
      return;
    end if;
    if v_bytes + p_bytes > 70000000 then
      return query select null::int, v_org, false, 'too_large'::text;
      return;
    end if;
    if v_ms + p_duration_ms > extract(epoch from (now() - v_started)) * 1000 + 60000 then
      return query select null::int, v_org, false, 'wall_clock'::text;
      return;
    end if;
  end if;
  insert into public.meeting_audio_chunks as c (meeting_id, org_id, seq, chunk_id, uploaded_by, started_at, duration_ms, bytes)
  values (
    p_meeting_id, v_org,
    coalesce((select max(x.seq) + 1 from public.meeting_audio_chunks x where x.meeting_id = p_meeting_id), 0),
    p_chunk_id, p_user_id, p_started_at, p_duration_ms, p_bytes
  )
  on conflict (meeting_id, chunk_id) do nothing;
  return query
    select c.seq, c.org_id, c.uploaded_at is not null, null::text
    from public.meeting_audio_chunks c
    where c.meeting_id = p_meeting_id and c.chunk_id = p_chunk_id;
end;
$$;
revoke all on function public.reserve_audio_chunk(uuid, uuid, uuid, timestamptz, int, int) from public, anon, authenticated;
grant execute on function public.reserve_audio_chunk(uuid, uuid, uuid, timestamptz, int, int) to service_role;

-- When a meeting's audio expires: 90 days after it ended. A meeting stuck in live/ending (more
-- than 24 h past its 4 h cap, i.e. 28 h after it started) counts 90 days from its last chunk.
create function public.audio_meeting_expired(p_meeting public.meetings, p_now timestamptz)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select case
    when p_meeting.status in ('live', 'ending') then
      p_meeting.started_at < p_now - interval '28 hours'
      and coalesce(
        (select max(c.created_at) from public.meeting_audio_chunks c where c.meeting_id = p_meeting.id),
        p_meeting.started_at
      ) < p_now - interval '90 days'
    else coalesce(p_meeting.ended_at, p_meeting.last_heartbeat_at, p_meeting.started_at) < p_now - interval '90 days'
  end;
$$;
revoke all on function public.audio_meeting_expired(public.meetings, timestamptz) from public, anon, authenticated;
grant execute on function public.audio_meeting_expired(public.meetings, timestamptz) to service_role;

-- What the cron deletes. p_now is a parameter so tests can move time.
create function public.audio_expired_objects(p_now timestamptz default now(), p_limit int default 1000)
returns setof text
language sql stable security definer set search_path = ''
as $$
  select o.name from storage.objects o
  left join public.meetings m
    on m.id = case
      when o.name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
      then split_part(o.name, '/', 2)::uuid
    end
  where o.bucket_id = 'meeting-audio'
    and (m.id is null or public.audio_meeting_expired(m, p_now))
  order by o.created_at
  limit p_limit;
$$;
revoke all on function public.audio_expired_objects(timestamptz, int) from public, anon, authenticated;
grant execute on function public.audio_expired_objects(timestamptz, int) to service_role;

-- Rows of expired meetings (their objects went first). Rows of deleted meetings cascade.
create function public.audio_expired_rows_delete(p_now timestamptz default now())
returns int
language sql volatile security definer set search_path = ''
as $$
  with expired as (
    select m.id from public.meetings m
    where exists (select 1 from public.meeting_audio_chunks c where c.meeting_id = m.id)
      and public.audio_meeting_expired(m, p_now)
  ),
  gone as (
    delete from public.meeting_audio_chunks c
    using expired e
    where c.meeting_id = e.id
    returning 1
  )
  select count(*)::int from gone;
$$;
revoke all on function public.audio_expired_rows_delete(timestamptz) from public, anon, authenticated;
grant execute on function public.audio_expired_rows_delete(timestamptz) to service_role;

create function public.audio_object_names(p_org_id uuid, p_meeting_id uuid default null)
returns setof text
language sql stable security definer set search_path = ''
as $$
  select o.name from storage.objects o
  where o.bucket_id = 'meeting-audio'
    and (
      case when p_meeting_id is null
        then o.name like p_org_id::text || '/%'
        -- By the meeting wherever its org folder is (the chunk's org is fixed at upload).
        else split_part(o.name, '/', 2) = p_meeting_id::text
      end
    )
  order by o.name;
$$;
revoke all on function public.audio_object_names(uuid, uuid) from public, anon, authenticated;
grant execute on function public.audio_object_names(uuid, uuid) to service_role;

-- The internal dashboard's list (ADMIN_EMAILS, checked in the app before the call): the latest
-- meetings with saved audio, newest first. Counts, the meeting's title and its org's name.
create function public.admin_audio_meetings(p_limit int default 50)
returns table (
  meeting_id uuid,
  title text,
  org_name text,
  org_kind text,
  started_at timestamptz,
  ended_at timestamptz,
  chunks int,
  audio_ms bigint,
  bytes bigint
)
language sql stable security definer set search_path = ''
as $$
  select m.id, m.title, o.name, o.kind, m.started_at, m.ended_at,
         count(*)::int, sum(c.duration_ms)::bigint, sum(c.bytes)::bigint
  from public.meeting_audio_chunks c
  join public.meetings m on m.id = c.meeting_id
  join public.orgs o on o.id = m.org_id
  where c.uploaded_at is not null
  group by m.id, o.id
  order by m.started_at desc
  limit least(greatest(p_limit, 1), 200);
$$;
revoke all on function public.admin_audio_meetings(int) from public, anon, authenticated;
grant execute on function public.admin_audio_meetings(int) to service_role;
