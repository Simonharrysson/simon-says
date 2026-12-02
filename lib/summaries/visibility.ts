import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/supabase/admin";

/**
 * May this account read the meeting's transcript? The one rule, transcript_visible() (0069): it can
 * see the meeting as a member (never a guest) of an org that shares its transcript. No account, or
 * a check that fails: no (the summary then leaves out what was drawn from the transcript).
 */
export async function transcriptVisible(userId: string | null, meetingId: string, db: SupabaseClient = supabaseAdmin()): Promise<boolean> {
  if (!userId) return false;
  const { data, error } = await db.rpc("transcript_visible", { p_user: userId, p_meeting_id: meetingId });
  if (error) {
    console.error(`transcript_visible: ${error.message}`.slice(0, 200));
    return false;
  }
  return data === true;
}
