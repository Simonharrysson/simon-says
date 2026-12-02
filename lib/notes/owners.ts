import "server-only";
import { resolveOwner, type RolePerson } from "@/lib/people/roles";
import { meetingTranscript } from "@/lib/privat/send";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { inferOwners, type OwnerRow } from "./owner-speech";

// A task's owner from its owner's own words (lib/notes/owner-speech.ts), once, at the meeting's
// end: after the last notes pass wrote the rows (save_note_rows sets every column a tick sends, so
// anything earlier would be overwritten) and before the summary reads them. The owner is written
// with owner_inferred = the same name (0092): while the two agree the meeting page says it was
// inferred from what they said; a person who changes the owner ends that. Only rows that still
// have no owner (also checked in the update itself). Logs counts only.

/** Fills the owners the transcript makes certain; returns how many tasks got one. */
export async function inferTaskOwners(meetingId: string, orgId: string): Promise<number> {
  const db = supabaseAdmin();
  const { data, error } = await db
    .from("note_items")
    .select("id, section, kind, owner, locked, deleted_by_human, carried_from_id, copy_of, source_segment_ids")
    .eq("meeting_id", meetingId)
    .is("owner", null);
  if (error) throw new Error(`owners: items: ${error.message}`);
  const rows = (data ?? []) as OwnerRow[];
  // Cheap first: no task without an owner that says where it was said, no transcript read.
  if (!rows.some((r) => r.source_segment_ids?.length && !r.copy_of && !r.id.endsWith("-t"))) return 0;
  const found = inferOwners(rows, await meetingTranscript(meetingId));
  if (!found.length) return 0;
  const people = await db.from("people").select("id, name, role").eq("org_id", orgId);
  if (people.error) throw new Error(`owners: people: ${people.error.message}`);
  let filled = 0;
  for (const f of found) {
    const personId = f.personId ?? resolveOwner(f.owner, (people.data ?? []) as RolePerson[])?.id ?? null;
    const res = await db
      .from("note_items")
      .update({ owner: f.owner, owner_person_id: personId, owner_inferred: f.owner })
      .eq("meeting_id", meetingId)
      .in("id", f.ids)
      .is("owner", null)
      .select("id");
    if (res.error) throw new Error(`owners: update: ${res.error.message}`);
    if (res.data?.length) filled++;
  }
  return filled;
}
