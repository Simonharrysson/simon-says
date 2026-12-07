import "server-only";
import { encrypt } from "@/lib/crypto";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { ENROL_MAX_BYTES, ENROL_MIN_SPEECH_S, ENROL_PER_HOUR, VOICE_CONSENT_VERSION } from "./consent";
import { embed } from "./embed";
import { voiceEnrolOn } from "./on";
import { encodeVoiceprint, meanEmbedding, speechSeconds, VOICE_MODEL, windows } from "./score";
import { parseWav } from "./wav";

// Konto → "Din röst": the person reads a few sentences aloud (≤ 28 s); the browser decodes its own
// recording and sends it as 16 kHz mono WAV (lib/voice/wav.ts). Our own function makes the
// voiceprint (lib/voice/embed.ts, in Stockholm): the mean embedding of 4 s windows of the reading.
// Only the voiceprint is kept (encrypted, voice_profiles, 0081/0106); the recording never leaves the
// function and is dropped from memory after the request.

export type EnrolResult = { ok: true } | { ok: false; reason: "off" | "consent" | "bad_audio" | "short" | "rate" | "failed" };

/** A 16 kHz mono WAV of at most ENROL_MAX_BYTES; anything else is refused before any work. */
export function readVoiceWav(bytes: Uint8Array, maxBytes: number): Float32Array | null {
  if (bytes.byteLength < 44 || bytes.byteLength > maxBytes) return null;
  return parseWav(bytes);
}

/** The voiceprint of a reading: windows of it embedded one by one, then averaged. */
export async function voiceprintOf(pcm: Float32Array): Promise<Float32Array> {
  const es: Float32Array[] = [];
  for (const [a, b] of windows(pcm.length)) es.push(await embed(pcm.subarray(a, b)));
  return meanEmbedding(es);
}

export async function enrolVoice(userId: string, bytes: Uint8Array, consentVersion: string): Promise<EnrolResult> {
  if (!voiceEnrolOn()) return { ok: false, reason: "off" };
  if (consentVersion !== VOICE_CONSENT_VERSION) return { ok: false, reason: "consent" };
  const pcm = readVoiceWav(bytes, ENROL_MAX_BYTES);
  if (!pcm) return { ok: false, reason: "bad_audio" };
  // Too little voice to learn from (silence, a cough): said so, nothing stored.
  if (speechSeconds(pcm) < ENROL_MIN_SPEECH_S) return { ok: false, reason: "short" };
  const db = supabaseAdmin();
  const { data: allowed, error: claimError } = await db.rpc("claim_voice_enrolment", { p_user_id: userId, p_max: ENROL_PER_HOUR });
  if (claimError) throw new Error(`enrol: claim: ${claimError.message}`);
  if (!allowed) return { ok: false, reason: "rate" };

  let print: Float32Array;
  try {
    print = await voiceprintOf(pcm);
  } catch (e) {
    console.error(`enrol ${userId}: ${(e as Error).message}`.slice(0, 300));
    return { ok: false, reason: "failed" };
  }
  const now = new Date().toISOString();
  const { error } = await db.from("voice_profiles").upsert(
    { user_id: userId, voiceprint_enc: encrypt(encodeVoiceprint(print)), model: VOICE_MODEL, consent_at: now, consent_version: consentVersion, created_at: now },
    { onConflict: "user_id" },
  );
  if (error) throw new Error(`enrol: save: ${error.message}`);
  return { ok: true };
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
