-- The structured meeting summary (lib/summaries/ai.ts): one Claude call when a förening's or
-- Företag's meeting ends, over the transcript (the Må-runda window left out) and the final notes.
-- Mailed in the Pocket AI layout (lib/summaries/rich-email.ts) and shown at the top of the meeting
-- page. Numbered 0085, not 0084: parallel branches may take 0084/0085.
--
-- Strictly additive and backward compatible:
-- * meeting_ai_summaries: one row per meeting, the stored answer (title, gist, topics, decisions,
--   tasks, open questions, talk time). No row = none (every older meeting, a test meeting, a
--   Privat möte, a failed or capped call: those get the notes-only e-mail as before).
-- * Everything in it is drawn from what was said, so it is SERVER-ONLY, like segments (0019): RLS
--   on with no policies, nothing granted to anon or authenticated. The server reads it with the
--   service role and shows or mails it only to whoever may read the transcript
--   (transcript_visible, 0069); everyone else gets the notes-only e-mail and no summary panel.
-- * The call is made at most once per meeting: it reuses meetings.summary_attempts and
--   summary_lease_until from 0045 (Privat), which förening meetings never used.

create table public.meeting_ai_summaries (
  meeting_id uuid primary key references public.meetings (id) on delete cascade,
  summary jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.meeting_ai_summaries enable row level security;
revoke all on table public.meeting_ai_summaries from public, anon, authenticated;
grant select, insert, update, delete on table public.meeting_ai_summaries to service_role;
