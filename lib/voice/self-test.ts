import "server-only";
import { decrypt } from "@/lib/crypto";
import { supabaseAdmin } from "@/lib/supabase/admin";
import type { SelfTestVerdict } from "./align";
import { MIN_TEST_SPEECH_S, TEST_MAX_BYTES, TEST_PER_DAY } from "./consent";
import { embed } from "./embed";
import { readVoiceWav } from "./enrol";
import { voiceEnrolOn } from "./on";
import { cosine, decodeVoiceprint, selfTestVerdict, speechSeconds, VOICE_MODEL } from "./score";

// "Testa" (Konto → "Din röst"): right after an enrolment the user may read three more short
// sentences (~12 s). Our own function embeds the clip and compares it with their own voiceprint and
// no one else's. The answer is on the same bars as a meeting (70 / 50, lib/voice/score.ts), or
// "short" when the clip holds too little speech to say anything. Like the enrolment, the clip never
// leaves the function and nothing about it or the result is kept.

export type SelfTestResult = ({ ok: true } & SelfTestVerdict) | { ok: false; reason: "off" | "no_voice" | "bad_audio" | "rate" | "failed" };

export async function testMyVoice(userId: string, bytes: Uint8Array): Promise<SelfTestResult> {
  if (!voiceEnrolOn()) return { ok: false, reason: "off" };
  const pcm = readVoiceWav(bytes, TEST_MAX_BYTES);
  if (!pcm) return { ok: false, reason: "bad_audio" };
  const db = supabaseAdmin();
  // Only the user's own voiceprint, read by their id from the signed-in session; never another's.
  const { data: profile, error: pe } = await db.from("voice_profiles").select("voiceprint_enc, model").eq("user_id", userId).maybeSingle();
  if (pe) throw new Error(`self-test: profile: ${pe.message}`);
  // An old voiceprint (another model) can't be compared: as good as none, record again.
  if (!profile?.voiceprint_enc || profile.model !== VOICE_MODEL) return { ok: false, reason: "no_voice" };
  const print = decodeVoiceprint(decrypt(profile.voiceprint_enc as string));
  if (!print) return { ok: false, reason: "no_voice" };
  // Too little speech: "short", without using up one of the day's tests.
  const speech = speechSeconds(pcm);
  if (speech < MIN_TEST_SPEECH_S) return { ok: true, outcome: "short" };
  const { data: allowed, error: claimError } = await db.rpc("claim_voice_test", { p_user_id: userId, p_max: TEST_PER_DAY });
  if (claimError) throw new Error(`self-test: claim: ${claimError.message}`);
  if (!allowed) return { ok: false, reason: "rate" };
  try {
    return { ok: true, ...selfTestVerdict(cosine(await embed(pcm), print), speech) };
  } catch (e) {
    console.error(`self-test ${userId}: ${(e as Error).message}`.slice(0, 300));
    return { ok: false, reason: "failed" };
  }
}

/**
 * Delete the notes of tests older than two days (the limit looks at the last 24 h). The claim also
 * removes them, but only when that user tests again; the cron makes "two days" hold for everyone.
 * Returns how many were deleted.
 */
export async function pruneVoiceTests(): Promise<number> {
  const { count, error } = await supabaseAdmin()
    .from("voice_tests")
    .delete({ count: "exact" })
    .lt("at", new Date(Date.now() - 2 * 86_400_000).toISOString());
  if (error) throw new Error(`voice tests: prune: ${error.message}`);
  return count ?? 0;
}
