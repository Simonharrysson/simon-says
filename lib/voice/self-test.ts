import "server-only";
import { randomUUID } from "node:crypto";
import { decrypt } from "@/lib/crypto";
import { getEnv } from "@/lib/env";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { selfTestVerdict, type IdentifyOutput, type SelfTestVerdict } from "./align";
import { TEST_MAX_BYTES, TEST_PER_DAY } from "./consent";
import { sniffAudio } from "./enrol";
import { getJob, PyannoteError, startIdentify, uploadMedia } from "./pyannote";
import { identifyUsd, MIN_BILLED_SECONDS, reserveVoiceSpend, voiceAccessLost, voiceBlockedToday } from "./spend";

// "Testa" (Konto → "Din röst"): right after an enrolment the user may read three more short
// sentences (~12 s), and pyannote's /identify checks that clip against their own voiceprint and no
// one else's. The answer is a confidence, shown on the same bars as a meeting (70 / 50), or "short"
// when the clip holds too little speech for pyannote to say anything (align.ts MIN_TEST_SPEECH_S).
// Like the enrolment sample, the clip is never stored by us: it goes to pyannote's temporary media store (deleted there within
// 48 h) and is dropped from memory after the request. Nothing about the result is kept either.

export type SelfTestResult =
  | ({ ok: true } & SelfTestVerdict)
  | { ok: false; reason: "off" | "no_voice" | "bad_audio" | "rate" | "busy" | "failed" };

const POLL_BUDGET_MS = 40_000;

/**
 * The lowest bitrate a test clip is booked at: Opus speech can be made at ~6 kbit/s, so a crafted
 * low-bitrate file can never hold more audio (and bill more) than booked. The page records at 32.
 */
export const TEST_BITRATE_FLOOR_BPS = 6_000;
const POLL_EVERY_MS = 1500;

export async function testMyVoice(userId: string, bytes: Uint8Array, opts: { sleep?: (ms: number) => Promise<void>; now?: () => number } = {}): Promise<SelfTestResult> {
  const env = getEnv();
  // Fail-safe: no key or no price, nothing is sent.
  if (!env.VOICE_ID_ENABLED || !env.PYANNOTE_API_KEY || env.PYANNOTE_USD_PER_HOUR === undefined || env.KILL_SWITCH) return { ok: false, reason: "off" };
  if (bytes.byteLength > TEST_MAX_BYTES) return { ok: false, reason: "bad_audio" };
  const type = sniffAudio(bytes);
  if (!type) return { ok: false, reason: "bad_audio" };
  const db = supabaseAdmin();
  // Only the user's own voiceprint, read by their id from the signed-in session; never another's.
  const { data: profile, error: pe } = await db.from("voice_profiles").select("voiceprint_enc").eq("user_id", userId).maybeSingle();
  if (pe) throw new Error(`self-test: profile: ${pe.message}`);
  if (!profile?.voiceprint_enc) return { ok: false, reason: "no_voice" };
  // Busy first: a refusal that sends nothing never uses up one of the day's tests.
  if (await voiceBlockedToday()) return { ok: false, reason: "busy" };
  // Booked by what pyannote could bill: the longest audio these bytes can hold at the lowest
  // bitrate (never the browser's word), and at least pyannote's 20 s minimum.
  const seconds = Math.max(MIN_BILLED_SECONDS, Math.ceil((bytes.byteLength * 8) / TEST_BITRATE_FLOOR_BPS));
  if (!(await reserveVoiceSpend(null, identifyUsd(seconds, env.PYANNOTE_USD_PER_HOUR)))) return { ok: false, reason: "busy" };
  // Claimed only now, just before the paid call (once sent, a failure at pyannote still counts).
  // Over the limit, the reservation above stays booked: a few hundredths of a cent, on the safe side.
  const { data: allowed, error: claimError } = await db.rpc("claim_voice_test", { p_user_id: userId, p_max: TEST_PER_DAY });
  if (claimError) throw new Error(`self-test: claim: ${claimError.message}`);
  if (!allowed) return { ok: false, reason: "rate" };

  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  let jobId: string;
  try {
    const url = await uploadMedia(`test-${randomUUID()}`, bytes, type);
    jobId = await startIdentify({ url, voiceprints: [{ label: userId, voiceprint: decrypt(profile.voiceprint_enc as string) }] });
  } catch (e) {
    console.error(`self-test ${userId}: ${(e as Error).message}`.slice(0, 300));
    if (e instanceof PyannoteError && (e.status === 402 || e.status === 403)) {
      await voiceAccessLost(e.status);
      return { ok: false, reason: "busy" };
    }
    return { ok: false, reason: "failed" };
  }

  const until = now() + POLL_BUDGET_MS;
  while (now() < until) {
    await sleep(POLL_EVERY_MS);
    let job;
    try {
      job = await getJob<IdentifyOutput>(jobId);
    } catch (e) {
      console.error(`self-test ${userId}: poll: ${(e as Error).message}`.slice(0, 300));
      continue;
    }
    if (job.status === "failed" || job.status === "canceled") {
      console.error(`self-test ${userId}: identify job ${job.status}`);
      return { ok: false, reason: "failed" };
    }
    if (job.status !== "succeeded") continue;
    // Too little speech: "short", never a score. Else the band from the exact score, shown in steps of 10.
    return { ok: true, ...selfTestVerdict(job.output, userId) };
  }
  console.error(`self-test ${userId}: identification took too long`);
  return { ok: false, reason: "failed" };
}

/**
 * Delete the notes of tests older than two days (the limit looks at the last 24 h). The claim also
 * removes them, but only when that user tests again; the 5-minute cron (/api/cron/finalize) makes
 * "two days" hold for everyone. Returns how many were deleted.
 */
export async function pruneVoiceTests(): Promise<number> {
  const { count, error } = await supabaseAdmin()
    .from("voice_tests")
    .delete({ count: "exact" })
    .lt("at", new Date(Date.now() - 2 * 86_400_000).toISOString());
  if (error) throw new Error(`voice tests: prune: ${error.message}`);
  return count ?? 0;
}
