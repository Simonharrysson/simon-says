import "server-only";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { AUDIO_BUCKET } from "./upload";

// The saved meeting audio (0079): removed immediately when a meeting or an org is deleted, and by
// the daily cron 90 days after the meeting ended (plus anything whose meeting is gone, as a net).
// Service role only; best effort where a user action triggers it (the cron catches what's left).

const REMOVE_BATCH = 100;

async function removeNames(names: string[]): Promise<number> {
  const storage = supabaseAdmin().storage.from(AUDIO_BUCKET);
  let removed = 0;
  for (let i = 0; i < names.length; i += REMOVE_BATCH) {
    const batch = names.slice(i, i + REMOVE_BATCH);
    const { data, error } = await storage.remove(batch);
    if (error) throw new Error(`meeting audio remove: ${error.message}`);
    removed += data?.length ?? 0;
  }
  return removed;
}

async function namesUnder(orgId: string, meetingId: string | null): Promise<string[]> {
  const { data, error } = await supabaseAdmin().rpc("audio_object_names", { p_org_id: orgId, p_meeting_id: meetingId });
  if (error) throw new Error(`audio_object_names: ${error.message}`);
  return (data ?? []) as string[];
}

/** "Radera mötet": every chunk of the meeting goes now. Never throws (the cron sweeps leftovers). */
export async function removeMeetingAudio(orgId: string, meetingId: string): Promise<number> {
  try {
    return await removeNames(await namesUnder(orgId, meetingId));
  } catch (err) {
    console.error(`delete ${meetingId}: audio not removed: ${(err as Error).message}`.slice(0, 300));
    return 0;
  }
}

/** Deleting an org: every chunk of every meeting it had. Never throws (the cron sweeps leftovers). */
export async function removeOrgAudio(orgId: string): Promise<number> {
  try {
    return await removeNames(await namesUnder(orgId, null));
  } catch (err) {
    console.error(`delete org ${orgId}: audio not removed: ${(err as Error).message}`.slice(0, 300));
    return 0;
  }
}

export interface AudioCleanupResult {
  objectsDeleted: number;
  rowsDeleted: number;
}

/** The daily cleanup: 90 days after the meeting ended, or once its meeting is gone. */
export async function cleanupExpiredAudio(now: Date = new Date()): Promise<AudioCleanupResult> {
  const db = supabaseAdmin();
  let objectsDeleted = 0;
  // A few rounds of 1000 per run; a backlog is worked off over the next days.
  for (let round = 0; round < 10; round++) {
    const { data, error } = await db.rpc("audio_expired_objects", { p_now: now.toISOString(), p_limit: 1000 });
    if (error) throw new Error(`audio_expired_objects: ${error.message}`);
    const names = (data ?? []) as string[];
    if (names.length === 0) break;
    objectsDeleted += await removeNames(names);
    if (names.length < 1000) break;
  }
  const { data: rows, error } = await db.rpc("audio_expired_rows_delete", { p_now: now.toISOString() });
  if (error) throw new Error(`audio_expired_rows_delete: ${error.message}`);
  return { objectsDeleted, rowsDeleted: Number(rows ?? 0) };
}
