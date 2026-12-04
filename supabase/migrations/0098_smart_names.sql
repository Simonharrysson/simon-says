-- Smart names: who is speaking, from what is said (2026-12-04). Placeholder number: renumber at merge.
--
-- * speaker_map.name_source: 'intro' when the name came from a clear self-introduction by that
--   label ("Hej, jag heter Miguel", lib/names/cues.ts). Such a row is stored with named_by 'round',
--   so an app from before this migration (or a rollback) treats it exactly as a name-round name:
--   below a person's naming and a recognised voice. The new app reads named_by 'round' +
--   name_source 'intro' as a certain intro (lib/voice/precedence.ts). Only written when the name
--   matches a known person exactly and, if that person has an enrolled voice, their voice matched
--   the line (lib/names/smart.ts); anything less is a suggestion.
-- * speaker_map.suggested_name / suggested_person_id: a SUGGESTION (being addressed, "Magnus, you
--   take the lead" + this label answered; or an intro that is not certain). Shown as "Magnus?" with
--   "Stämmer" on the live page, never in the notes, Doc, transcript names, Närvarande or Taltid
--   until a person confirms it (which names the label, named_by 'human'). display_name stays the
--   label, so nothing that reads display_name sees a suggestion.
--
-- Strictly additive: three nullable columns; named_by's check is unchanged. The old app ignores
-- them. The new app reads them in a query of their own and logs (never fails) without them; apply
-- before deploying so intros and suggestions are stored.

alter table public.speaker_map
  add column name_source text check (name_source is null or name_source = 'intro'),
  add column suggested_name text check (suggested_name is null or length(btrim(suggested_name)) between 1 and 100),
  add column suggested_person_id uuid references public.people (id) on delete set null;
