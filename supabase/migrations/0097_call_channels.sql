-- Video calls: who is talking, by the side of the call (2026-12-04).
--
-- In a video call (meetings.capture_source = 'call', 0058) the browser keeps the user's MIC and the
-- call TAB as separate inputs. ElevenLabs still hears one mixed stream (one realtime session: no
-- extra cost); each 100 ms block also carries each side's loudness, and every transcript line is
-- posted with the side that holds its time span (lib/audio/channels.ts). The mic side is the person
-- recording; the tab side is the others in the call (lib/voice/precedence.ts).
--
-- * segments.channel: 'mic', 'tab', or null (a room meeting, an older page, crosstalk, a line too
--   short to tell). Written by ingest_segments, only for a call meeting (lib/segments/ingest.ts).
--   No sound and no loudness track is stored: one word per line.
-- * el_sessions.recorded_by: the user whose browser minted the session (the token route). The mic
--   side is that person: another member may take a meeting over. Null for sessions from before
--   this migration (their mic lines then name nobody).
-- * meeting_call_guests: at the start of a call meeting, how many others the meeting's calendar
--   event lists (the starter and declined guests left out) and, when exactly one and they are in the
--   org's people list, their person id. Never a guest's name or address. A förening: its chosen
--   calendar; Privat and a Företag: the starter's own event with a video link covering the start.
--   Service role only. Goes with the meeting.
-- * ingest_segments: the same function and signature as 0081, now also writing `channel` (an
--   unknown value becomes null instead of refusing the batch). The old app sends no channel.
--
-- Strictly additive: two nullable columns, one new table and the redefined function; the old app
-- ignores them. Apply before deploying the new app: it reads segments.channel for call meetings (room
-- meetings never read it) and writes el_sessions.recorded_by (best effort).

alter table public.segments add column channel text;
-- Added NOT VALID, then validated on its own (a short lock for the add; existing rows are all null).
alter table public.segments add constraint segments_channel_check check (channel in ('mic', 'tab')) not valid;
alter table public.segments validate constraint segments_channel_check;

alter table public.el_sessions add column recorded_by uuid references auth.users (id) on delete set null;

create table public.meeting_call_guests (
  meeting_id uuid primary key references public.meetings (id) on delete cascade,
  others int not null check (others >= 0),
  person_id uuid references public.people (id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.meeting_call_guests enable row level security;
revoke all on table public.meeting_call_guests from public, anon, authenticated, service_role;
grant select, insert, update, delete on table public.meeting_call_guests to service_role;

create or replace function public.ingest_segments(p_meeting_id uuid, p_rows jsonb, p_merges jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  c_runs_per_min constant int := 120;
  c_chars_per_min constant int := 20000;
  c_chars_total constant int := 600000;
  v_new_runs int;
  v_new_chars bigint;
  v_merge_labels int;
  v_recent_runs int;
  v_recent_chars bigint;
  v_total_chars bigint;
  v_stored int;
  m jsonb;
  f text;
  v_into text;
  v_cur text;
  v_hops int;
  v_known boolean;
begin
  perform pg_advisory_xact_lock(hashtext(p_meeting_id::text));

  -- Its own name (0081's _ingest_new2 has no channel, and a pooled session may still hold it).
  create temp table if not exists pg_temp._ingest_new3 (
    el_session_id text, segment_index int, run_index int, speaker text, text text,
    start_ms bigint, end_ms bigint, lang text, wall_start_at timestamptz, channel text
  ) on commit drop;
  truncate pg_temp._ingest_new3;

  -- New keys only (not stored yet), one row per key.
  insert into pg_temp._ingest_new3
  select distinct on (r.el_session_id, r.segment_index, r.run_index)
    r.el_session_id, r.segment_index, r.run_index, r.speaker, r.text, r.start_ms, r.end_ms, r.lang, r.wall_start_at,
    -- Anything but 'mic' / 'tab' is no side (the column's check would refuse the whole batch).
    case when r.channel in ('mic', 'tab') then r.channel end
  from jsonb_to_recordset(p_rows) as r(
    el_session_id text, segment_index int, run_index int, speaker text, text text,
    start_ms bigint, end_ms bigint, lang text, wall_start_at timestamptz, channel text
  )
  where not exists (
    select 1 from public.segments s
    where s.el_session_id = r.el_session_id and s.segment_index = r.segment_index and s.run_index = r.run_index
  );

  select count(*), coalesce(sum(length(text)), 0) into v_new_runs, v_new_chars from pg_temp._ingest_new3;

  select count(*) into v_merge_labels from (
    select distinct mm ->> 'el_session_id' as sid, ff
    from jsonb_array_elements(p_merges) mm, jsonb_array_elements_text(mm -> 'from') ff
  ) x;

  select count(*), coalesce(sum(length(text)), 0) into v_recent_runs, v_recent_chars
  from public.segments where meeting_id = p_meeting_id and created_at > now() - interval '60 seconds';
  select coalesce(sum(length(text)), 0) into v_total_chars from public.segments where meeting_id = p_meeting_id;

  if v_recent_runs + v_new_runs + v_merge_labels > c_runs_per_min then
    return jsonb_build_object('status', 'rate_limited');
  end if;
  if v_recent_chars + v_new_chars > c_chars_per_min then
    return jsonb_build_object('status', 'chars_per_min');
  end if;
  if v_total_chars + v_new_chars > c_chars_total then
    return jsonb_build_object('status', 'chars_total');
  end if;

  -- Merges: every `from` label must have appeared in that session's segments (stored or in
  -- this batch); no cycles.
  for m in select * from jsonb_array_elements(p_merges) loop
    v_into := m ->> 'into';
    for f in select jsonb_array_elements_text(m -> 'from') loop
      if f = v_into then continue; end if;
      select exists (
        select 1 from public.segments s
        where s.meeting_id = p_meeting_id and s.el_session_id = m ->> 'el_session_id' and s.speaker = f
      ) or exists (
        select 1 from pg_temp._ingest_new3 n where n.el_session_id = m ->> 'el_session_id' and n.speaker = f
      ) into v_known;
      if not v_known then
        return jsonb_build_object('status', 'unknown_speaker');
      end if;
      -- Would `into` already resolve to `f`?
      v_cur := v_into; v_hops := 0;
      while v_cur is not null and v_hops < 50 loop
        if v_cur = f then return jsonb_build_object('status', 'merge_cycle'); end if;
        select sm.merged_into_label into v_cur from public.speaker_map sm
        where sm.meeting_id = p_meeting_id and sm.el_session_id = m ->> 'el_session_id' and sm.speaker_label = v_cur;
        v_hops := v_hops + 1;
      end loop;
    end loop;
  end loop;

  insert into public.segments (meeting_id, el_session_id, segment_index, run_index, speaker, text, start_ms, end_ms, lang, wall_start_at, channel)
  select p_meeting_id, el_session_id, segment_index, run_index, speaker, text, start_ms, end_ms, lang, wall_start_at, channel from pg_temp._ingest_new3
  on conflict do nothing;
  get diagnostics v_stored = row_count;

  for m in select * from jsonb_array_elements(p_merges) loop
    v_into := m ->> 'into';
    for f in select jsonb_array_elements_text(m -> 'from') loop
      if f = v_into then continue; end if;
      insert into public.speaker_map (meeting_id, el_session_id, speaker_label, display_name, merged_into_label)
      values (p_meeting_id, m ->> 'el_session_id', f, f, v_into)
      on conflict (meeting_id, el_session_id, speaker_label)
      do update set merged_into_label = excluded.merged_into_label, needs_confirm = false;
    end loop;
  end loop;

  return jsonb_build_object('status', 'ok', 'stored', v_stored);
end;
$$;
revoke all on function public.ingest_segments(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.ingest_segments(uuid, jsonb, jsonb) to service_role;
