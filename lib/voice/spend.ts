import "server-only";
import { getEnv } from "@/lib/env";
import { defaultMailer, type Mailer } from "@/lib/mail";
import { supabaseAdmin } from "@/lib/supabase/admin";

// Röster's cost guard: pyannote's spend goes into the same daily ledger as ElevenLabs and Claude
// (usage_daily.usd, so GLOBAL_DAILY_USD sees it) and into usage_daily.voice_usd, capped by
// VOICE_DAILY_USD. Check and booking are one SQL call under one lock (reserve_voice_spend), so
// concurrent submits can't overshoot. Without a configured price nothing is sent (fail-safe).

/** Booked against no förening (an enrolment is a person's, not a förening's). */
const NO_ORG = "00000000-0000-0000-0000-000000000000";

/** pyannote bills /identify by audio duration, at least 20 s a job. */
export const MIN_BILLED_SECONDS = 20;
/** A chunk is ~30 s; never bill more than this for one, whatever the browser claimed. */
export const MAX_CHUNK_SECONDS = 35;
/** The lowest bitrate a real chunk can have (the recorder uses 24 kbit/s Opus). */
export const BITRATE_FLOOR_BPS = 16_000;

/**
 * Seconds of audio to budget for a chunk, never trusting the browser's claim alone: the least of
 * the claim, what the bytes can hold at the bitrate floor, and 35 s; at least pyannote's 20 s.
 */
export function chunkSeconds(claimedMs: number, bytes: number): number {
  const claim = Number.isFinite(claimedMs) ? Math.max(0, claimedMs) / 1000 : MAX_CHUNK_SECONDS;
  const byBytes = (Math.max(0, bytes) * 8) / BITRATE_FLOOR_BPS;
  const s = Math.min(claim, byBytes, MAX_CHUNK_SECONDS);
  return Math.max(MIN_BILLED_SECONDS, Math.ceil(s));
}

export function identifyUsd(seconds: number, usdPerHour: number): number {
  return (Math.max(MIN_BILLED_SECONDS, seconds) / 3600) * usdPerHour;
}

/**
 * Reserve (and book) `usd` of pyannote spend for today, atomically. False: over a cap, a kill
 * switch, or no price configured; nothing was booked and nothing may be sent.
 */
export async function reserveVoiceSpend(orgId: string | null, usd: number | undefined): Promise<boolean> {
  const env = getEnv();
  if (env.KILL_SWITCH || usd === undefined || !Number.isFinite(usd)) return false;
  const { data, error } = await supabaseAdmin().rpc("reserve_voice_spend", {
    p_org_id: orgId ?? NO_ORG,
    p_usd: usd,
    p_voice_cap: env.VOICE_DAILY_USD,
    p_global_cap: env.GLOBAL_DAILY_USD,
  });
  if (error) throw new Error(`reserveVoiceSpend: ${error.message}`);
  return data === true;
}

/** Is pyannote refusing us today (402/403 seen)? Then nothing is sent until tomorrow. */
export async function voiceBlockedToday(): Promise<boolean> {
  const { data, error } = await supabaseAdmin().from("voice_alerts").select("day").eq("day", new Date().toISOString().slice(0, 10)).eq("kind", "access").limit(1);
  if (error) {
    console.error(`voice alerts: ${error.message}`.slice(0, 200));
    return false;
  }
  return (data ?? []).length > 0;
}

/**
 * pyannote said 402/403 (the trial or plan ended, a revoked key): the first time a day, mail the
 * admin; from then on nothing is sent that day. Never throws.
 */
export async function voiceAccessLost(status: number, mailer: Mailer = defaultMailer()): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin().rpc("claim_voice_alert", { p_kind: "access" });
    if (error) throw new Error(error.message);
    if (data !== true) return;
    await mailer.send({
      to: getEnv().ALARM_EMAIL,
      subject: "⚠️ Simon Says: röstigenkänningen är avstängd hos pyannote",
      text: [
        `pyannoteAI svarade ${status} (provperioden eller planen kan ha tagit slut, eller nyckeln är spärrad).`,
        "Mötena fortsätter med ElevenLabs talaretiketter. Inga fler anrop i dag; i morgon försöker vi en gång till.",
      ].join("\n"),
    });
  } catch (e) {
    console.error(`voice access alert: ${(e as Error).message}`.slice(0, 200));
  }
}
