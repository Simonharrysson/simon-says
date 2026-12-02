-- A task's owner from its owner's own words. Additive and backward compatible.
--
-- * note_items.owner_inferred: the name the server set as owner because the task's own source line
--   (0069) was that person's first-person promise ("jag skickar länken"), said by a speaker known
--   for sure (lib/notes/owner-speech.ts). Written once at the meeting's end, only on a task that
--   had no owner (lib/notes/owners.ts, service role). The owner counts as inferred only while
--   owner = owner_inferred, so a person's change to the owner ends the hint without touching this.
--   save_note_rows (0069) leaves it alone (not one of its columns). Null = not inferred (every row
--   so far). Readable like the rest of the row (note_items_select); no new grant.

alter table public.note_items add column owner_inferred text;
