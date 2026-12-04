-- Smart names: who is speaking, from what is said (2026-12-04). Placeholder number: renumber at merge.
--
-- * speaker_map.named_by gains 'intro': a clear self-introduction by that label ("Hej, jag heter
--   Miguel", lib/names/cues.ts), certain at any point of the meeting. It beats a recognised voice
--   (70–84) and the name round, never a person's naming or the mic side (lib/voice/precedence.ts).
-- * speaker_map.suggested_name / suggested_person_id: being addressed ("Magnus, you take the lead"
--   and this label answered within ~5 s). A SUGGESTION only: shown as "Magnus?" with "Stämmer" on
--   the live page, never in the notes, Doc, transcript names, Närvarande or Taltid until a person
--   confirms it (which names the label, named_by 'human'). Only names from the meeting's invitees,
--   the org's people and names confirmed in its earlier meetings. display_name stays the label, so
--   nothing that reads display_name sees a suggestion.
--
-- Strictly additive: two nullable columns and a wider check. The old app ignores them. The new app
-- reads the suggestion columns in a query of their own and logs (never fails) without them; apply
-- before deploying so intros and suggestions are stored.

alter table public.speaker_map drop constraint if exists speaker_map_named_by_check;
alter table public.speaker_map add constraint speaker_map_named_by_check check (named_by in ('human', 'round', 'intro')) not valid;
alter table public.speaker_map validate constraint speaker_map_named_by_check;

alter table public.speaker_map
  add column suggested_name text check (suggested_name is null or length(btrim(suggested_name)) between 1 and 100),
  add column suggested_person_id uuid references public.people (id) on delete set null;
