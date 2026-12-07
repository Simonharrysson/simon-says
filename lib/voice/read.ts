import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/lib/supabase/admin";
import type { VoiceTurn } from "./align";
import { nameLines, NO_VOICES, type MeetingVoices, type VoiceSegment, type VoiceUser } from "./lines";
import { VOICE_MODEL } from "./score";

// Röster: a meeting's recognised voices, for the notes tick and the live page (service role only).
// One small query when nobody was recognised; nothing else is read then.

const MAX_TURNS = 5000;

/**
 * The meeting's recognised turns, the names of their people, and the people (ids) in the org with an
 * enrolled voice (whose own voiceprint was sent: a label named for one of them is never overruled
 * by another voice, lib/voice/precedence.ts); null when nobody was recognised.
 */
export async function loadVoiceData(
  meetingId: string,
  /** The service-role client (the bench's export passes its own; never a user's client). */
  db: SupabaseClient = supabaseAdmin(),
): Promise<{ turns: VoiceTurn[]; users: Map<string, VoiceUser>; enrolled: Set<string> } | null> {
  const { data, error } = await db
    .from("voice_turns")
    .select("user_id, start_at, end_at, confidence, line_key")
    .eq("meeting_id", meetingId)
    .order("start_at")
    .limit(MAX_TURNS);
  if (error) {
    // Voices are a bonus: a failed read never stops the notes or the live page.
    console.error(`voices ${meetingId}: ${error.message}`.slice(0, 200));
    return null;
  }
  const rows = (data ?? []) as { user_id: string; start_at: string; end_at: string; confidence: number; line_key?: string | null }[];
  if (!rows.length) return null;
  const turns: VoiceTurn[] = rows.map((r) => ({ userId: r.user_id, startMs: Date.parse(r.start_at), endMs: Date.parse(r.end_at), confidence: Number(r.confidence), ...(r.line_key ? { lineKey: r.line_key } : {}) }));
  const matched = [...new Set(turns.map((t) => t.userId))];
  const { data: cands, error: ce } = await db.rpc("voice_candidates_for", { p_meeting_id: meetingId, p_model: VOICE_MODEL }).select("user_id");
  if (ce) {
    console.error(`voices ${meetingId}: candidates: ${ce.message}`.slice(0, 200));
    return null;
  }
  const candidates = new Set(((cands ?? []) as { user_id: string }[]).map((c) => c.user_id));
  const ids = [...new Set([...matched, ...candidates])];
  const { data: names, error: ne } = await db.rpc("voice_names", { p_meeting_id: meetingId, p_user_ids: ids });
  if (ne) {
    console.error(`voices ${meetingId}: names: ${ne.message}`.slice(0, 200));
    return null;
  }
  const users = new Map<string, VoiceUser>();
  const enrolled = new Set<string>();
  for (const n of (names ?? []) as { user_id: string; name: string | null; person_id: string | null }[]) {
    if (n.name && matched.includes(n.user_id)) users.set(n.user_id, { name: n.name, personId: n.person_id });
    if (n.person_id && (candidates.has(n.user_id) || matched.includes(n.user_id))) enrolled.add(n.person_id);
  }
  return { turns, users, enrolled };
}

export async function loadMeetingVoices(meetingId: string, meetingStartedAt: string, segments: VoiceSegment[], db?: SupabaseClient): Promise<MeetingVoices> {
  const data = await loadVoiceData(meetingId, db);
  if (!data) return NO_VOICES;
  return nameLines(segments, Date.parse(meetingStartedAt), data.turns, data.users, data.enrolled);
}
