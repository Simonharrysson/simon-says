-- Live-page fixes from a real meeting (2026-12-01). Additive and backward compatible.
--
-- * orgs.meeting_language (Mötesspråk): the language ElevenLabs transcribes the förening's
--   meetings in: 'sv', 'en' or 'auto' (detect, mixed languages). null: never chosen, so the
--   language of whoever starts the meeting (user_settings.locale, Swedish by default). Auto-detect
--   heard Swedish as Norwegian. Admins change it (column grant; orgs_update lets admins only).
--   Privat ignores it (always the owner's language).
-- * meeting_events kind 'tip': one row per "Tips från Claude" call on the live page, counts only
--   (never the tips' text, never the transcript). The route counts them to cap the calls per
--   meeting. The tips themselves are shown once to the person running the meeting and not stored.

alter table public.orgs
  add column meeting_language text check (meeting_language in ('sv', 'en', 'auto'));
grant update (meeting_language) on table public.orgs to authenticated;

alter table public.meeting_events drop constraint if exists meeting_events_kind_check;
alter table public.meeting_events add constraint meeting_events_kind_check check (
  kind in (
    'tick_ok', 'tick_failed', 'tick_conflict', 'doc_paused', 'reconnect', 'consent', 'alarm', 'started',
    'ended', 'abandoned', 'resumed', 'test_started', 'paused', 'unpaused', 'name_round', 'final_without_claude',
    'agenda_anchored', 'format_learned', 'followup_prefilled', 'checkin', 'summary', 'end_tasks', 'task_setting',
    'invites', 'tip'
  )
);
