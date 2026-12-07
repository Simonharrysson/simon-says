import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { voiceEnrolOn } from "./on";
import { loadMyVoice } from "./profile";

// Smart names: a gentle nudge to enrol (Konto → Din röst, GDPR art. 9 consent). Shown only to the
// person themselves, on their own Hem, when they have been named in NUDGE_MEETINGS+ meetings and
// have not enrolled. Dismissible for a year (VOICE_NUDGE_COOKIE). Nobody else's voice is ever
// learned: Röster only uses voiceprints people made themselves.

/** Named (confirmed) in at least this many meetings. */
export const NUDGE_MEETINGS = 3;
/** "Inte nu" hides the nudge (read by the server, so nothing jumps on the next visit). */
export const VOICE_NUDGE_COOKIE = "ss_rost_nudge";

/** The number of distinct (non-test) meetings where a person linked to `userId` was named for certain. */
export async function namedMeetingCount(userId: string): Promise<number> {
  const db = supabaseAdmin();
  const { data: people, error: pe } = await db.from("people").select("id").eq("member_user_id", userId);
  if (pe) throw new Error(`nudge: people: ${pe.message}`);
  const ids = ((people ?? []) as { id: string }[]).map((p) => p.id);
  if (!ids.length) return 0;
  const { data: rows, error: re } = await db
    .from("speaker_map")
    .select("meeting_id")
    .in("person_id", ids)
    .eq("needs_confirm", false)
    .eq("split", false)
    .limit(500);
  if (re) throw new Error(`nudge: named: ${re.message}`);
  const meetingIds = [...new Set(((rows ?? []) as { meeting_id: string }[]).map((r) => r.meeting_id))];
  if (meetingIds.length < NUDGE_MEETINGS) return meetingIds.length;
  const { count, error: me } = await db.from("meetings").select("id", { count: "exact", head: true }).in("id", meetingIds).eq("is_test", false);
  if (me) throw new Error(`nudge: meetings: ${me.message}`);
  return count ?? 0;
}

/** Which nudge, if any. */
export type VoiceNudgeKind = false | "add" | "stale";

/**
 * The nudge to show: "stale" to someone whose voiceprint is of the old model (they chose to add their
 * voice once: ask them to record again, 0106); "add" when known not enrolled and named in enough
 * meetings; false when voices are off, it was dismissed, or unknown. Never throws.
 */
export async function voiceNudgeDue(db: SupabaseClient, userId: string, dismissed: boolean): Promise<VoiceNudgeKind> {
  if (dismissed || !voiceEnrolOn()) return false;
  try {
    const voice = await loadMyVoice(db);
    if (voice?.stale) return "stale";
    if (voice?.enrolled !== false) return false; // enrolled, or unknown: never guess
    return (await namedMeetingCount(userId)) >= NUDGE_MEETINGS ? "add" : false;
  } catch (e) {
    console.error(`voice nudge: ${(e as Error).message}`.slice(0, 200));
    return false;
  }
}
