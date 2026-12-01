-- The structured meeting summary (lib/summaries/ai.ts): one Claude call when a förening's or
-- Företag's meeting ends, over the transcript (the Må-runda window left out) and the final notes.
-- Mailed in the Pocket AI layout (lib/summaries/rich-email.ts) and shown at the top of the meeting
-- page. Numbered 0086, not 0084: parallel branches may take 0084/0085.
--
-- Strictly additive and backward compatible:
-- * meetings.ai_summary: the stored answer (title, gist, topics, decisions, tasks, open questions,
--   talk time); null = none (every older meeting, a test meeting, a Privat möte, a failed or
--   capped call: those get the notes-only e-mail as before).
-- * Written by the server only (service role): authenticated has only select and delete on
--   meetings (0002), so no member can write what others read. Read by whoever may see the
--   meeting (meetings_select, meetings_guest_select), like its decisions and tasks.
-- * The call is made at most once per meeting: it reuses summary_attempts and
--   summary_lease_until from 0045 (Privat), which förening meetings never used.

alter table public.meetings add column if not exists ai_summary jsonb;
