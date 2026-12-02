-- Röster (PR #103): "Stämmer inte" on a voice. Additive and backward compatible.
--
-- * speaker_map.voice_off: a person said the voice heard on this label's lines is wrong ("även
--   Simon (röst) · Stämmer inte" on the live page). From then on no recognised voice names this
--   label or its lines in this meeting (the live list, the notes, the Doc transcript, Närvarande,
--   the Privat summary); the label keeps its own name. Written only by the speakers PATCH route
--   (service role), so no new grant.

alter table public.speaker_map add column voice_off boolean not null default false;
