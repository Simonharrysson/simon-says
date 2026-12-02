-- The protocol lives in Simon Says, PR A (spec 2026-12-02): the meeting's document is edited line
-- by line in the app. Additive and backward compatible.
--
-- 1. note_items.edited_at / edited_by: a person edited, added, ticked or deleted this line in the
--    app. Such a row is locked (as a line a person edited in the Doc), but its stored fields are the
--    truth (lib/docs/notes.ts diffHumanEdits keeps it while the Doc still shows what we wrote).
--    note_items.done_by: who ticked a task done in the app (a later hint on the page). Never set
--    by the tick's save (it carries the stored value).
-- 2. meetings.agenda_outline: the agenda items in Doc order with their labels ([{key, label, role}]),
--    kept by the tick; the document's headings. Readable as the meeting row is (members, guests).
-- 3. save_note_rows (the tick's atomic save) never overwrites or drops a row a person edited in
--    the app after the tick read it: a stored edited_at must come back unchanged for the row to be
--    written, and an edited row is never deleted. Checked on the locked row itself (the ON CONFLICT
--    ... WHERE and the DELETE's WHERE see the latest committed version), so an edit landing while
--    a tick runs always wins.

alter table public.note_items
  add column if not exists edited_at timestamptz,
  add column if not exists edited_by uuid references auth.users (id) on delete set null,
  add column if not exists done_by uuid references auth.users (id) on delete set null;

alter table public.meetings
  add column if not exists agenda_outline jsonb;

create or replace function public.save_note_rows(p_meeting_id uuid, p_lease_id uuid, p_rows jsonb)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
begin
  perform 1 from public.meetings mt
  where mt.id = p_meeting_id and mt.tick_lease_id = p_lease_id
  for update;
  if not found then
    return false;
  end if;

  insert into public.note_items as n (
    meeting_id, id, section, text, owner, due, locked, deleted_by_human, last_rendered_text, range_name, position,
    kind, anchor, done, owner_person_id, carried_from_meeting, carried_from_id, copy_of, done_when, due_date,
    source_segment_ids, said_at_ms, edited_at, edited_by
  )
  select
    p_meeting_id, r.id, r.section, r.text, r.owner, r.due,
    coalesce(r.locked, false), coalesce(r.deleted_by_human, false), r.last_rendered_text, r.range_name,
    coalesce(r.position, 0),
    r.kind, r.anchor, coalesce(r.done, false), r.owner_person_id, r.carried_from_meeting, r.carried_from_id, r.copy_of,
    -- A row without the key (code from before the migration, during a deploy rollover) keeps the
    -- stored value; a row with the key (null included) sets it, so new code can still clear it.
    case when e ? 'done_when' then r.done_when else cur.done_when end,
    case when e ? 'due_date' then r.due_date else cur.due_date end,
    case when e ? 'source_segment_ids' then r.source_segment_ids else cur.source_segment_ids end,
    case when e ? 'said_at_ms' then r.said_at_ms else cur.said_at_ms end,
    -- The tick never sets an edit: it carries what it read (compared below).
    case when e ? 'edited_at' then r.edited_at else cur.edited_at end,
    cur.edited_by
  from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) e
  cross join lateral jsonb_to_record(e) as r(
    id text, section text, text text, owner text, due text, locked boolean, deleted_by_human boolean,
    last_rendered_text text, range_name text, position int,
    kind text, anchor text, done boolean, owner_person_id uuid, carried_from_meeting uuid, carried_from_id text,
    copy_of text, done_when text, due_date date, source_segment_ids text[], said_at_ms bigint, edited_at timestamptz
  )
  left join public.note_items cur on cur.meeting_id = p_meeting_id and cur.id = r.id
  where true -- ends the join, so "on conflict" below is not read as a join condition
  on conflict (meeting_id, id) do update set
    section = excluded.section,
    text = excluded.text,
    owner = excluded.owner,
    due = excluded.due,
    locked = excluded.locked,
    deleted_by_human = excluded.deleted_by_human,
    last_rendered_text = excluded.last_rendered_text,
    range_name = excluded.range_name,
    position = excluded.position,
    kind = excluded.kind,
    anchor = excluded.anchor,
    done = excluded.done,
    owner_person_id = excluded.owner_person_id,
    carried_from_meeting = excluded.carried_from_meeting,
    carried_from_id = excluded.carried_from_id,
    copy_of = excluded.copy_of,
    done_when = excluded.done_when,
    due_date = excluded.due_date,
    source_segment_ids = excluded.source_segment_ids,
    said_at_ms = excluded.said_at_ms
  -- A person's app edit the tick did not read (made while it ran, or a newer one): theirs stands.
  where n.edited_at is null or n.edited_at = excluded.edited_at;

  delete from public.note_items n
  where n.meeting_id = p_meeting_id
    and n.edited_at is null
    and n.id not in (select e->>'id' from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) e);
  return true;
end;
$$;
revoke all on function public.save_note_rows(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_note_rows(uuid, uuid, jsonb) to service_role;
