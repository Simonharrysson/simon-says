-- Live updates without polling (2026-12-04). Placeholder number: renumber at merge if 0097–0099
-- are taken by then.
--
-- The live page and the meeting page used to re-read the document, the speakers, the tasks and
-- the drift corrections every few seconds. Now the database tells them WHEN something changed,
-- and they re-read it through the same API routes as before (RLS, the same role checks).
--
-- No login token ever reaches the browser (Simon's rule): the browser listens ANONYMOUSLY (anon
-- key) on a PUBLIC Realtime Broadcast channel whose name is a server-made secret:
-- * public.meeting_signal_topics: per meeting, two random topics (192 bits each, gen_random_bytes):
--     doc_topic   given to whoever may read the meeting (members by the meeting rule, live guests)
--                 by the document read; signals 'notes' and 'meeting';
--     live_topic  given only to someone with transcript access (the speakers read's rule: the
--                 starter, or a member when the org shares its transcript, never Privat);
--                 signals 'speakers', 'segments', 'corrections'.
--   Service role only (RLS on, no policies, no grants): the app hands a topic out only after the
--   viewer's own read passed.
-- * What goes over the wire is {"kind": "..."} and nothing else: never a row, never an id. No table
--   joins the supabase_realtime publication.
-- * Rotation: when someone may lose access (a member removed or demoted, a guest revoked, the
--   meeting's audience, the org's tree/kind/transcript setting, a person's group, an attendee
--   removed), the affected meetings' topics are deleted, after one last ping on the old topics.
--   Everyone still allowed re-reads (the ping), gets the NEW topics with that read and moves over;
--   whoever lost access gets 404 and stops. Fresh topics are made at the next allowed read.
-- * A signal can never block a write: every send is wrapped (exception → warning).
-- Strictly additive: one table, functions, triggers.

create table public.meeting_signal_topics (
  meeting_id uuid primary key references public.meetings (id) on delete cascade,
  doc_topic text not null unique,
  live_topic text not null unique,
  created_at timestamptz not null default now()
);
alter table public.meeting_signal_topics enable row level security;
revoke all on public.meeting_signal_topics from public, anon, authenticated;
grant select, insert, delete on public.meeting_signal_topics to service_role;

-- A meeting's topics, made on first ask. Service role only: the caller (the app) has already
-- checked that the viewer may read the meeting.
create function public.meeting_signal_topics_ensure(p_meeting_id uuid)
returns table (doc_topic text, live_topic text)
language plpgsql volatile security definer set search_path = ''
as $$
begin
  insert into public.meeting_signal_topics (meeting_id, doc_topic, live_topic)
  select p_meeting_id,
         'd' || encode(extensions.gen_random_bytes(24), 'hex'),
         'l' || encode(extensions.gen_random_bytes(24), 'hex')
  where exists (select 1 from public.meetings where id = p_meeting_id)
  on conflict (meeting_id) do nothing;
  return query select t.doc_topic, t.live_topic from public.meeting_signal_topics t where t.meeting_id = p_meeting_id;
end;
$$;
revoke all on function public.meeting_signal_topics_ensure(uuid) from public, anon, authenticated;
grant execute on function public.meeting_signal_topics_ensure(uuid) to service_role;

-- One broadcast. Never raises: a Realtime problem must not fail the write that caused it.
create function public.realtime_ping(p_topic text, p_kind text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if p_topic is null then
    return;
  end if;
  begin
    perform realtime.send(jsonb_build_object('kind', p_kind), 'changed', p_topic, false);
  exception when others then
    raise warning 'realtime_ping: %', sqlerrm;
  end;
end;
$$;
revoke all on function public.realtime_ping(text, text) from public, anon, authenticated;

-- The meeting's signal. p_which: 'doc' | 'live'. No topics yet = nobody listening = nothing to do.
create function public.realtime_signal(p_meeting_id uuid, p_which text, p_kind text)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_topic text;
begin
  if p_meeting_id is null then
    return;
  end if;
  begin
    select case when p_which = 'live' then t.live_topic else t.doc_topic end into v_topic
    from public.meeting_signal_topics t where t.meeting_id = p_meeting_id;
  exception when others then
    raise warning 'realtime_signal: %', sqlerrm;
    return;
  end;
  perform public.realtime_ping(v_topic, p_kind);
end;
$$;
revoke all on function public.realtime_signal(uuid, text, text) from public, anon, authenticated;

-- Statement-level: one signal per meeting per statement (a notes write of 20 lines sends one).
-- TG_ARGV[0]: 'doc' | 'live'; TG_ARGV[1]: the kind. Every table here has meeting_id.
create function public.realtime_signal_rows()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r record;
begin
  begin
    if tg_op = 'DELETE' then
      for r in select distinct meeting_id from old_rows loop
        perform public.realtime_signal(r.meeting_id, tg_argv[0], tg_argv[1]);
      end loop;
    else
      for r in select distinct meeting_id from new_rows loop
        perform public.realtime_signal(r.meeting_id, tg_argv[0], tg_argv[1]);
      end loop;
    end if;
  exception when others then
    raise warning 'realtime_signal_rows: %', sqlerrm;
  end;
  return null;
end;
$$;
revoke all on function public.realtime_signal_rows() from public, anon, authenticated;

-- note_items: the document, the tasks.
create trigger note_items_signal_ins after insert on public.note_items
  referencing new table as new_rows for each statement execute function public.realtime_signal_rows('doc', 'notes');
create trigger note_items_signal_upd after update on public.note_items
  referencing new table as new_rows for each statement execute function public.realtime_signal_rows('doc', 'notes');
create trigger note_items_signal_del after delete on public.note_items
  referencing old table as old_rows for each statement execute function public.realtime_signal_rows('doc', 'notes');

-- speaker_map: names given to voices.
create trigger speaker_map_signal_ins after insert on public.speaker_map
  referencing new table as new_rows for each statement execute function public.realtime_signal_rows('live', 'speakers');
create trigger speaker_map_signal_upd after update on public.speaker_map
  referencing new table as new_rows for each statement execute function public.realtime_signal_rows('live', 'speakers');
create trigger speaker_map_signal_del after delete on public.speaker_map
  referencing old table as old_rows for each statement execute function public.realtime_signal_rows('live', 'speakers');

-- el_sessions: a new session, the name round done, a session closed.
create trigger el_sessions_signal_ins after insert on public.el_sessions
  referencing new table as new_rows for each statement execute function public.realtime_signal_rows('live', 'speakers');
create trigger el_sessions_signal_upd after update on public.el_sessions
  referencing new table as new_rows for each statement execute function public.realtime_signal_rows('live', 'speakers');

-- segments: new lines (perhaps a new voice for the speaker list). The page throttles its re-read.
create trigger segments_signal_ins after insert on public.segments
  referencing new table as new_rows for each statement execute function public.realtime_signal_rows('live', 'segments');

-- segments: a drift fix replaced a line's text (rare; row-level so it can filter on the column).
create function public.realtime_signal_correction()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.realtime_signal(new.meeting_id, 'live', 'corrections');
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
    perform public.realtime_signal(new.id, 'doc', 'meeting');
  end if;
  if old.current_el_session_id is distinct from new.current_el_session_id then
    perform public.realtime_signal(new.id, 'live', 'speakers');
  end if;
  return null;
end;
$$;
revoke all on function public.realtime_signal_meeting() from public, anon, authenticated;
create trigger meetings_signal_upd after update on public.meetings
  for each row execute function public.realtime_signal_meeting();

-- ---------------------------------------------------------------------------------------------
-- Rotation. Deletes the topics (one last ping on the old ones, so the allowed re-read and move to
-- new topics; the rest get 404). Never raises.
create function public.rotate_meeting_signal_topics(p_meeting_ids uuid[])
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  r record;
begin
  if p_meeting_ids is null or cardinality(p_meeting_ids) = 0 then
    return;
  end if;
  begin
    for r in delete from public.meeting_signal_topics t where t.meeting_id = any (p_meeting_ids) returning t.doc_topic, t.live_topic loop
      perform public.realtime_ping(r.doc_topic, 'meeting');
      perform public.realtime_ping(r.live_topic, 'speakers');
    end loop;
  exception when others then
    raise warning 'rotate_meeting_signal_topics: %', sqlerrm;
  end;
end;
$$;
revoke all on function public.rotate_meeting_signal_topics(uuid[]) from public, anon, authenticated;
grant execute on function public.rotate_meeting_signal_topics(uuid[]) to service_role;

-- Every meeting of an org that has topics.
create function public.rotate_org_signal_topics(p_org uuid)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform public.rotate_meeting_signal_topics(array(
    select t.meeting_id from public.meeting_signal_topics t join public.meetings m on m.id = t.meeting_id where m.org_id = p_org
  ));
end;
$$;
revoke all on function public.rotate_org_signal_topics(uuid) from public, anon, authenticated;

-- One trigger function for every "access may have shrunk" change. TG_ARGV[0] says what the row
-- points at: 'org' (old.org_id), 'org_id' (old.id: the orgs table), 'meeting' (old.meeting_id),
-- 'meeting_row' (old.id and old.org_id: the meetings table).
create function public.rotate_signal_topics_trg()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  begin
    case tg_argv[0]
      when 'org' then perform public.rotate_org_signal_topics(old.org_id);
      when 'org_id' then perform public.rotate_org_signal_topics(old.id);
      when 'meeting' then perform public.rotate_meeting_signal_topics(array[old.meeting_id]);
      when 'meeting_row' then perform public.rotate_meeting_signal_topics(array[old.id]);
    end case;
  exception when others then
    raise warning 'rotate_signal_topics_trg: %', sqlerrm;
  end;
  return null;
end;
$$;
revoke all on function public.rotate_signal_topics_trg() from public, anon, authenticated;

-- A member leaves, is removed or changes role.
create trigger org_members_rotate_signals after delete or update of role, org_id, user_id on public.org_members
  for each row execute function public.rotate_signal_topics_trg('org');
-- The org's kind, its tree (groups_enabled) or whether it shares its transcript.
create trigger orgs_rotate_signals after update of kind, groups_enabled, share_transcript on public.orgs
  for each row when ((old.kind, old.groups_enabled, old.share_transcript) is distinct from (new.kind, new.groups_enabled, new.share_transcript))
  execute function public.rotate_signal_topics_trg('org_id');
-- A person's place in the tree (Företag/tree visibility) or their account link.
create trigger people_rotate_signals after delete or update of group_id, member_user_id, org_id on public.people
  for each row execute function public.rotate_signal_topics_trg('org');
-- A group moved in the tree.
create trigger groups_rotate_signals after delete or update of depth on public.groups
  for each row execute function public.rotate_signal_topics_trg('org');
-- The meeting's audience: private, its group, its org, who started it.
create trigger meetings_rotate_signals after update of private, group_id, org_id, started_by on public.meetings
  for each row when ((old.private, old.group_id, old.org_id, old.started_by) is distinct from (new.private, new.group_id, new.org_id, new.started_by))
  execute function public.rotate_signal_topics_trg('meeting_row');
-- An attendee taken off the meeting.
create trigger meeting_attendees_rotate_signals after delete on public.meeting_attendees
  for each row execute function public.rotate_signal_topics_trg('meeting');
-- A guest's access removed (or the grant deleted).
create trigger meeting_guests_rotate_signals after delete or update of revoked_at on public.meeting_guests
  for each row execute function public.rotate_signal_topics_trg('meeting');
