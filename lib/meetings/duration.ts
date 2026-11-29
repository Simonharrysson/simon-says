import "server-only";
import { supabaseAdmin } from "@/lib/supabase/admin";

import { meetingSeconds } from "./seconds";

export { meetingSeconds };

/** The last transcript line's end (meeting-relative ms) of a meeting, or null without any. */
export async function transcriptEndMs(meetingId: string): Promise<number | null> {
  try {
    const { data, error } = await supabaseAdmin()
      .from("segments")
      .select("end_ms")
      .eq("meeting_id", meetingId)
      .order("end_ms", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const end = (data as { end_ms: number | string } | null)?.end_ms;
    return end == null ? null : Number(end);
  } catch (err) {
    // The span alone is still right for every real meeting: never fail a page over it.
    console.error(`duration: segments: ${(err as Error).message}`);
    return null;
  }
}

/** `meetingSeconds` with the transcript read here (only for an ended meeting). */
export async function readMeetingSeconds(m: { id: string; started_at: string; ended_at?: string | null }): Promise<number | null> {
  if (!m.ended_at) return null;
  return meetingSeconds(m.started_at, m.ended_at, await transcriptEndMs(m.id));
}
