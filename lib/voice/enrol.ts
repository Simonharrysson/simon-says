import "server-only";
import { randomUUID } from "node:crypto";
import { encrypt } from "@/lib/crypto";
import { getEnv } from "@/lib/env";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { ENROL_MAX_BYTES, ENROL_PER_HOUR, VOICE_CONSENT_VERSION } from "./consent";
import { reserveVoiceSpend, voiceAccessLost, voiceBlockedToday } from "./spend";
import { getJob, PyannoteError, startVoiceprint, uploadMedia, VOICE_MODEL } from "./pyannote";

// Konto → "Din röst": the person reads a few sentences aloud (≤ 28 s), the browser sends the
// recording here, pyannote makes a voiceprint of it, and only the voiceprint is kept (encrypted,
// voice_profiles, 0081). The recording itself is never stored by us: it goes straight to pyannote's
// temporary media store (deleted there within 48 h) and is dropped from memory after the request.

export type EnrolResult =
  | { ok: true }
  | { ok: false; reason: "off" | "consent" | "bad_audio" | "rate" | "busy" | "failed" };

/** How long the request waits for the voiceprint (pyannote takes a few seconds). */
const POLL_BUDGET_MS = 40_000;
const POLL_EVERY_MS = 1500;

/** WebM (Chrome, Firefox) or MP4 (Safari); anything else is refused before any paid call. */
export function sniffAudio(bytes: Uint8Array): "audio/webm" | "audio/mp4" | null {
  if (bytes.byteLength < 12 || bytes.byteLength > ENROL_MAX_BYTES) return null;
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return "audio/webm";
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return "audio/mp4";
  return null;
}

export async function enrolVoice(
  userId: string,
  bytes: Uint8Array,
  consentVersion: string,
  opts: { sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<EnrolResult> {
  const env = getEnv();
  // Fail-safe: no key or no price, nothing is sent.
  if (!env.PYANNOTE_API_KEY || env.PYANNOTE_USD_PER_VOICEPRINT === undefined || env.KILL_SWITCH) return { ok: false, reason: "off" };
  if (consentVersion !== VOICE_CONSENT_VERSION) return { ok: false, reason: "consent" };
  const type = sniffAudio(bytes);
  if (!type) return { ok: false, reason: "bad_audio" };
  const db = supabaseAdmin();
  const { data: allowed, error: claimError } = await db.rpc("claim_voice_enrolment", { p_user_id: userId, p_max: ENROL_PER_HOUR });
  if (claimError) throw new Error(`enrol: claim: ${claimError.message}`);
  if (!allowed) return { ok: false, reason: "rate" };
  if (await voiceBlockedToday()) return { ok: false, reason: "busy" };
  // Reserved and booked before the call, atomically (reserve_voice_spend).
  if (!(await reserveVoiceSpend(null, env.PYANNOTE_USD_PER_VOICEPRINT))) return { ok: false, reason: "busy" };

  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  let jobId: string;
  try {
    const url = await uploadMedia(`enrol-${randomUUID()}`, bytes, type);
    jobId = await startVoiceprint(url);
  } catch (e) {
    console.error(`enrol ${userId}: ${(e as Error).message}`.slice(0, 300));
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
      job = await getJob<{ voiceprint?: unknown }>(jobId);
    } catch (e) {
      console.error(`enrol ${userId}: poll: ${(e as Error).message}`.slice(0, 300));
      continue;
    }
    if (job.status === "failed" || job.status === "canceled") {
      console.error(`enrol ${userId}: voiceprint job ${job.status}`);
      return { ok: false, reason: "failed" };
    }
    if (job.status !== "succeeded") continue;
    const vp = job.output?.voiceprint;
    if (typeof vp !== "string" || vp.length < 100 || vp.length > 15_000 || !/^[A-Za-z0-9+/=]+$/.test(vp)) {
      console.error(`enrol ${userId}: voiceprint missing or malformed`);
      return { ok: false, reason: "failed" };
    }
    const { error } = await db.from("voice_profiles").upsert(
      {
        user_id: userId,
        voiceprint_enc: encrypt(vp),
        model: VOICE_MODEL,
        consent_at: new Date().toISOString(),
        consent_version: consentVersion,
        created_at: new Date().toISOString(),
      },
      { onConflict: "user_id" },
    );
    if (error) throw new Error(`enrol: save: ${error.message}`);
    return { ok: true };
  }
  console.error(`enrol ${userId}: voiceprint took too long`);
  return { ok: false, reason: "failed" };
}

/**
 * The request body, read only up to `max` bytes: past it the stream is cancelled and null returned
 * (an enrolment never needs more; a huge upload is never buffered).
 */
export async function readLimited(body: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}
