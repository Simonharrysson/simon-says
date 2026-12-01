-- Live-page fixes from a real meeting (2026-12-01). Additive and backward compatible.
--
-- * orgs.meeting_language (Mötesspråk): the language ElevenLabs transcribes the förening's
--   meetings in: 'sv', 'en' or 'auto' (detect, mixed languages). null: never chosen, so the
--   language of whoever starts the meeting (user_settings.locale, Swedish by default). Auto-detect
--   heard Swedish as Norwegian. Admins change it (column grant; orgs_update lets admins only).
--   Privat ignores it (always the owner's language).
-- * speaker_map.split: a person said "Inte samma person" on the live page: this label was taken
--   back out of the speaker it had been merged with. A manual decision: neither a recognised voice
--   nor the name round names it (or merges it back) again; only a person naming it clears it.
-- * meeting_events kind 'tip': one row per "Tips från Claude" call on the live page, counts only
--   (never the tips' text, never the transcript). The route counts them to cap the calls per
--   meeting. The tips themselves are shown once to the person running the meeting and not stored.

alter table public.orgs
  add column meeting_language text check (meeting_language in ('sv', 'en', 'auto'));
grant update (meeting_language) on table public.orgs to authenticated;

alter table public.speaker_map add column split boolean not null default false;

alter table public.meeting_events drop constraint if exists meeting_events_kind_check;
alter table public.meeting_events add constraint meeting_events_kind_check check (
  kind in (
    'tick_ok', 'tick_failed', 'tick_conflict', 'doc_paused', 'reconnect', 'consent', 'alarm', 'started',
    'ended', 'abandoned', 'resumed', 'test_started', 'paused', 'unpaused', 'name_round', 'final_without_claude',
    'agenda_anchored', 'format_learned', 'followup_prefilled', 'checkin', 'summary', 'end_tasks', 'task_setting',
    'invites', 'tip'
  )
);

-- One tips call claimed atomically (service role): under a lock on the meeting row, refused when
-- the meeting has had p_max calls ('cap') or one less than p_gap_seconds ago ('soon'); otherwise
-- the count-only 'tip' event is written and its id returned ('ok'). Two requests at once never
-- both pass. The route deletes the event again when the call to Claude fails (release).
create function public.claim_tip(p_meeting_id uuid, p_max int, p_gap_seconds int)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_count int;
  v_last timestamptz;
  v_id bigint;
begin
  perform 1 from public.meetings m where m.id = p_meeting_id for update;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  select count(*), max(e.at) into v_count, v_last
  from public.meeting_events e where e.meeting_id = p_meeting_id and e.kind = 'tip';
  if v_count >= p_max then
    return jsonb_build_object('status', 'cap');
  end if;
  if v_last is not null and v_last > now() - make_interval(secs => p_gap_seconds) then
    return jsonb_build_object('status', 'soon');
  end if;
  insert into public.meeting_events (meeting_id, kind, detail)
  values (p_meeting_id, 'tip', jsonb_build_object('n', v_count + 1))
  returning id into v_id;
  return jsonb_build_object('status', 'ok', 'id', v_id);
end;
$$;
revoke all on function public.claim_tip(uuid, int, int) from public, anon, authenticated;
grant execute on function public.claim_tip(uuid, int, int) to service_role;
