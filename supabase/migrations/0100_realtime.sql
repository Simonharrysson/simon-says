-- Live updates without polling (2026-12-04). Placeholder number: renumber at merge if 0097–0099
-- are taken by then.
--
-- The live page and the meeting page used to re-read the document, the speakers, the tasks and
-- the drift corrections every few seconds. Now the database tells them WHEN something changed,
-- and they re-read it through the same API routes as before (RLS, the same role checks).
--
-- What goes over the wire is a SIGNAL, never a row: Realtime Broadcast from the database
-- (realtime.send) on a PRIVATE channel, payload {"kind": "<what changed>"} and nothing else. No
-- table is added to the supabase_realtime publication (postgres_changes would stream rows, and
-- sends DELETE events to every subscriber regardless of RLS). So segments, speaker_map,
-- el_sessions and the rest stay exactly as readable as before: not at all, for most of them.
--
-- Two topics per meeting:
-- * meeting:<id>       kinds 'notes' (note_items changed), 'meeting' (its status/title/agenda).
--                      Readable by whoever may read the meeting row (members, a guest with a live
--                      grant): checked against meetings' own RLS, as the subscriber.
-- * meeting-live:<id>  kinds 'speakers' (speaker_map / el_sessions / the current session),
--                      'segments' (new transcript lines: new voices), 'corrections' (drift fixes).
--                      Members only (is_meeting_member, the speaker_map rule): a guest never learns
--                      even WHEN someone spoke.
--
-- Who may listen: the policy below on realtime.messages (Realtime Authorization). Nobody may SEND
-- (no insert policy): a browser cannot fake a signal; only these triggers send, as the definer.
-- Strictly additive: new functions, triggers and one policy. Writes never fail because of a signal
-- (realtime.send swallows its own errors and only raises a warning).

-- ---------------------------------------------------------------------------------------------
-- May the caller (auth.uid(), from the Realtime connection's JWT) listen on this topic?
-- Malformed topics (anything but the two shapes with a uuid) are false, never an error.
create function public.realtime_may_listen(p_topic text)
returns boolean
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v_kind text;
  v_id uuid;
begin
  if p_topic is null or (select auth.uid()) is null then
    return false;
  end if;
  if p_topic ~ '^meeting:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_kind := 'meeting';
    v_id := substr(p_topic, 9)::uuid;
  elsif p_topic ~ '^meeting-live:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_kind := 'live';
    v_id := substr(p_topic, 14)::uuid;
  else
    return false;
  end if;
  if v_kind = 'meeting' then
    -- As the caller (security invoker): exactly the meetings RLS (members, Företag rules, guests).
    return exists (select 1 from public.meetings m where m.id = v_id);
  end if;
  return public.is_meeting_member(v_id);
end;
$$;
revoke all on function public.realtime_may_listen(text) from public, anon;
grant execute on function public.realtime_may_listen(text) to authenticated, service_role;

create policy meeting_signals_listen on realtime.messages for select to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and public.realtime_may_listen((select realtime.topic()))
  );

-- ---------------------------------------------------------------------------------------------
-- The signal itself. Definer: the writers (service role, a member's PATCH) need no rights on
-- realtime.*. Only {"kind"} leaves the database.
create function public.realtime_signal(p_topic text, p_meeting_id uuid, p_kind text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if p_meeting_id is null then
    return;
  end if;
  perform realtime.send(jsonb_build_object('kind', p_kind), 'changed', p_topic || ':' || p_meeting_id::text, true);
end;
$$;
revoke all on function public.realtime_signal(text, uuid, text) from public, anon, authenticated;

-- Statement-level: one signal per meeting per statement (a notes write of 20 lines sends one).
-- TG_ARGV[0]: 'meeting' | 'meeting-live'; TG_ARGV[1]: the kind. Every table has meeting_id.
create function public.realtime_signal_rows()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r record;
begin
  if tg_op = 'DELETE' then
    for r in select distinct meeting_id from old_rows loop
      perform public.realtime_signal(tg_argv[0], r.meeting_id, tg_argv[1]);
    end loop;
  else
    for r in select distinct meeting_id from new_rows loop
      perform public.realtime_signal(tg_argv[0], r.meeting_id, tg_argv[1]);
    end loop;
  end if;
  return null;
end;
$$;
revoke all on function public.realtime_signal_rows() from public, anon, authenticated;

-- note_items: the document, the tasks.
create trigger note_items_signal_ins after insert on public.note_items
  referencing new table as new_rows for each statement execute function public.realtime_signal_rows('meeting', 'notes');
create trigger note_items_signal_upd after update on public.note_items
  referencing new table as new_rows for each statement execute function public.realtime_signal_rows('meeting', 'notes');
create trigger note_items_signal_del after delete on public.note_items
  referencing old table as old_rows for each statement execute function public.realtime_signal_rows('meeting', 'notes');

-- speaker_map: names given to voices.
create trigger speaker_map_signal_ins after insert on public.speaker_map
  referencing new table as new_rows for each statement execute function public.realtime_signal_rows('meeting-live', 'speakers');
create trigger speaker_map_signal_upd after update on public.speaker_map
  referencing new table as new_rows for each statement execute function public.realtime_signal_rows('meeting-live', 'speakers');
create trigger speaker_map_signal_del after delete on public.speaker_map
  referencing old table as old_rows for each statement execute function public.realtime_signal_rows('meeting-live', 'speakers');

-- el_sessions: a new session, the name round done, a session closed.
create trigger el_sessions_signal_ins after insert on public.el_sessions
  referencing new table as new_rows for each statement execute function public.realtime_signal_rows('meeting-live', 'speakers');
create trigger el_sessions_signal_upd after update on public.el_sessions
  referencing new table as new_rows for each statement execute function public.realtime_signal_rows('meeting-live', 'speakers');

-- segments: new lines (perhaps a new voice for the speaker list). The page throttles its re-read.
create trigger segments_signal_ins after insert on public.segments
  referencing new table as new_rows for each statement execute function public.realtime_signal_rows('meeting-live', 'segments');

-- segments: a drift fix replaced a line's text (rare; row-level so it can filter on the column).
create function public.realtime_signal_correction()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.realtime_signal('meeting-live', new.meeting_id, 'corrections');
  return null;
end;
$$;
revoke all on function public.realtime_signal_correction() from public, anon, authenticated;
create trigger segments_signal_corrected after update of corrected_at on public.segments
  for each row when (old.corrected_at is distinct from new.corrected_at)
  execute function public.realtime_signal_correction();

-- meetings: what the pages show of the row itself. Not on every write (heartbeats, costs).
create function public.realtime_signal_meeting()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if (old.status, old.title, old.ended_at, old.layout, old.agenda_outline, old.agenda_labels, old.agenda_roles, old.format_profile_id)
     is distinct from
     (new.status, new.title, new.ended_at, new.layout, new.agenda_outline, new.agenda_labels, new.agenda_roles, new.format_profile_id) then
    perform public.realtime_signal('meeting', new.id, 'meeting');
  end if;
  if old.current_el_session_id is distinct from new.current_el_session_id then
    perform public.realtime_signal('meeting-live', new.id, 'speakers');
  end if;
  return null;
end;
$$;
revoke all on function public.realtime_signal_meeting() from public, anon, authenticated;
create trigger meetings_signal_upd after update on public.meetings
  for each row execute function public.realtime_signal_meeting();
