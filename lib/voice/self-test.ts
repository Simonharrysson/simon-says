import "server-only";
import { randomUUID } from "node:crypto";
import { decrypt } from "@/lib/crypto";
import { getEnv } from "@/lib/env";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { selfConfidence, selfTestOutcome, shownConfidence, type IdentifyOutput, type SelfTestOutcome } from "./align";
import { TEST_MAX_BYTES, TEST_PER_DAY } from "./consent";
import { sniffAudio } from "./enrol";
import { getJob, PyannoteError, startIdentify, uploadMedia } from "./pyannote";
import { BITRATE_FLOOR_BPS, identifyUsd, MIN_BILLED_SECONDS, reserveVoiceSpend, voiceAccessLost, voiceBlockedToday } from "./spend";

// "Testa" (Konto → "Din röst"): right after an enrolment the user may read one more short sentence,
// and pyannote's /identify checks that clip against their own voiceprint and no one else's. The
// answer is a confidence, shown on the same bars as a meeting (70 / 50). Like the enrolment sample,
// the clip is never stored by us: it goes to pyannote's temporary media store (deleted there within
// 48 h) and is dropped from memory after the request. Nothing about the result is kept either.

export type SelfTestResult =
  | { ok: true; outcome: SelfTestOutcome; confidence: number }
  | { ok: false; reason: "off" | "no_voice" | "bad_audio" | "rate" | "busy" | "failed" };

const POLL_BUDGET_MS = 40_000;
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
  const { data: allowed, error: claimError } = await db.rpc("claim_voice_test", { p_user_id: userId, p_max: TEST_PER_DAY });
  if (claimError) throw new Error(`self-test: claim: ${claimError.message}`);
  if (!allowed) return { ok: false, reason: "rate" };
  if (await voiceBlockedToday()) return { ok: false, reason: "busy" };
  // Booked by what pyannote could bill: the longest audio these bytes can hold at the lowest
  // bitrate (never the browser's word), and at least pyannote's 20 s minimum.
  const seconds = Math.max(MIN_BILLED_SECONDS, Math.ceil((bytes.byteLength * 8) / BITRATE_FLOOR_BPS));
  if (!(await reserveVoiceSpend(null, identifyUsd(seconds, env.PYANNOTE_USD_PER_HOUR)))) return { ok: false, reason: "busy" };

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
    const confidence = selfConfidence(job.output, userId);
    // The band from the exact score; the user sees it only in steps of 10.
    return { ok: true, outcome: selfTestOutcome(confidence), confidence: shownConfidence(confidence) };
  }
  console.error(`self-test ${userId}: identification took too long`);
  return { ok: false, reason: "failed" };
}
