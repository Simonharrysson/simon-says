import "server-only";
import { getEnv } from "@/lib/env";
import { dayUsd } from "@/lib/db/usage";
import { supabaseAdmin } from "@/lib/supabase/admin";

// Röster's cost guard: pyannote's spend goes into the same daily ledger as ElevenLabs and Claude
// (usage_daily.usd, so GLOBAL_DAILY_USD sees it) and also into usage_daily.voice_usd, with its own
// cap VOICE_DAILY_USD. Over either cap nothing is sent: meetings carry on with ElevenLabs' labels.

/** Booked against no förening (an enrolment is a person's, not a förening's). */
const NO_ORG = "00000000-0000-0000-0000-000000000000";

/** pyannote bills /identify by audio duration, at least 20 s a job. */
export const MIN_BILLED_SECONDS = 20;

export function identifyUsd(audioMs: number, usdPerHour: number): { seconds: number; usd: number } {
  const seconds = Math.max(MIN_BILLED_SECONDS, Math.ceil(Math.max(0, audioMs) / 1000));
  return { seconds, usd: (seconds / 3600) * usdPerHour };
}

/** May we spend `usd` more on pyannote today? Never under KILL_SWITCH. */
export async function voiceSpendAllowed(usd: number): Promise<boolean> {
  const env = getEnv();
  if (env.KILL_SWITCH) return false;
  const [all, voice] = await Promise.all([dayUsd(), voiceDayUsd()]);
  return all + usd <= env.GLOBAL_DAILY_USD && voice + usd <= env.VOICE_DAILY_USD;
}

export async function voiceDayUsd(): Promise<number> {
  const { data, error } = await supabaseAdmin().rpc("voice_day_usd");
  if (error) throw new Error(`voiceDayUsd: ${error.message}`);
  return Number(data ?? 0);
}

/** Book pyannote spend. Never throws (a failed booking is logged, the work already happened). */
export async function bookVoiceUsd(orgId: string | null, usd: number): Promise<void> {
  if (!(usd > 0)) return;
  const { error } = await supabaseAdmin().rpc("record_voice_usage", { p_org_id: orgId ?? NO_ORG, p_usd: usd });
  if (error) console.error(`voice usage: ${error.message}`.slice(0, 200));
}
