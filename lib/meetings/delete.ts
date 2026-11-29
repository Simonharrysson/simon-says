import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { removeMeetingAudio } from "@/lib/audio/storage";
import { deleteMeeting, type DeleteResult } from "@/lib/db/orgs";
import { appCreatedDoc } from "@/lib/docs/access-state";
import { trashDoc } from "@/lib/docs/create";
import { getGoogleAuth } from "@/lib/google/client";
import { orgDriveClient } from "@/lib/google/drive-account";
import { supabaseAdmin } from "@/lib/supabase/admin";

// "Radera mötet" (org list, Privat page, DELETE /api/meetings/[id]): the meeting goes (as the
// signed-in user: RLS decides who may, exactly as before), then its Google Doc goes to the Drive
// trash (recoverable for 30 days; never a permanent delete). Best effort: a Doc that cannot be
// trashed never keeps the meeting; the caller tells the user to remove it in Drive.
//
// - Only a Doc Simon Says created (appCreatedDoc): a förening's own agenda Doc stays.
// - Only a Doc no other meeting uses (an agenda or prepared Doc can hold several meetings).
// - With the credential that made it: the förening's Drive account (0070 drive_account_sub) and
//   only that one, else the starter's grant, then the deleting user's.
// - A prepared agenda (0033) whose Doc this was: its row goes too (it would point at a trashed Doc).
// - The meeting's saved audio (0079) is removed from storage at once, with or without a Doc.

/** What happened to the meeting's Doc: none (no Doc, or not deleted), trashed, kept (not ours / shared), failed. */
export type DocOutcome = "none" | "trashed" | "kept" | "failed";

interface DocFacts {
  org_id: string;
  started_by: string | null;
  doc_id: string | null;
  agenda_doc?: boolean | null;
  app_created_doc?: boolean | null;
  drive_account_sub?: string | null;
}

export async function deleteMeetingWithDoc(db: SupabaseClient, userId: string, meetingId: string): Promise<{ result: DeleteResult; doc: DocOutcome }> {
  // Read before the delete (the row is gone afterwards); acted on only once the user's delete went through.
  // `*`: app_created_doc (0030) and drive_account_sub (0070) when the database has them.
  const { data, error } = await supabaseAdmin().from("meetings").select("*").eq("id", meetingId).maybeSingle();
  if (error) console.error(`delete ${meetingId}: read Doc facts: ${error.message}`);
  const facts = (data ?? null) as DocFacts | null;

  const result = await deleteMeeting(db, meetingId);
  // Its saved audio (0079) goes now, Doc or not; best effort, the daily cron sweeps what's left.
  if (result === "deleted" && facts?.org_id) await removeMeetingAudio(facts.org_id, meetingId);
  if (result !== "deleted" || !facts?.doc_id) return { result, doc: "none" };
  try {
    return { result, doc: await trashMeetingDoc(meetingId, facts as DocFacts & { doc_id: string }, userId) };
  } catch (err) {
    console.error(`delete ${meetingId}: Doc not trashed: ${(err as Error).message}`);
    return { result, doc: "failed" };
  }
}

async function trashMeetingDoc(meetingId: string, m: DocFacts & { doc_id: string }, userId: string): Promise<DocOutcome> {
  if (!appCreatedDoc(m)) return "kept";
  const admin = supabaseAdmin();
  const { count, error } = await admin.from("meetings").select("id", { count: "exact", head: true }).eq("doc_id", m.doc_id).neq("id", meetingId);
  if (error) throw new Error(`other meetings on the Doc: ${error.message}`);
  if ((count ?? 0) > 0) return "kept";

  await trashWithMaker(m, userId);

  const { error: prepError } = await admin.from("prepared_agendas").delete().eq("org_id", m.org_id).eq("doc_id", m.doc_id);
  if (prepError && prepError.code !== "42P01" && prepError.code !== "PGRST205") console.error(`delete ${meetingId}: prepared agenda row: ${prepError.message}`);
  return "trashed";
}

/** The förening's account when it made the Doc (no other account then); else the starter's grant, then the deleter's. */
async function trashWithMaker(m: DocFacts & { doc_id: string }, userId: string): Promise<void> {
  if (m.drive_account_sub) {
    await trashDoc(await orgDriveClient(m.org_id, m.drive_account_sub), m.doc_id);
    return;
  }
  const users = [...new Set([m.started_by, userId].filter((u): u is string => Boolean(u)))];
  let last: Error = new Error("no credential");
  for (const user of users) {
    try {
      await trashDoc(await getGoogleAuth(user), m.doc_id);
      return;
    } catch (err) {
      last = err as Error;
    }
  }
  throw last;
}
