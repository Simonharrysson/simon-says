import { NextResponse, type NextRequest } from "next/server";
import { followWsUrl, devWsOverride, mintToken } from "@/lib/elevenlabs/token";
import { getEnv } from "@/lib/env";
import { crossSite } from "@/lib/origin";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { FOLLOW_MAX_SECONDS, FOLLOW_PER_DAY, FOLLOW_PER_HOUR } from "@/lib/voice/consent";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });

/**
 * Konto → "Din röst": a single-use ElevenLabs realtime token, so the page can follow the words as
 * the signed-in user reads the sentences (lib/voice/follow.ts). Multilang (the sentences mix
 * Swedish and English), so no body. The session closes after FOLLOW_MAX_SECONDS; the text stays in
 * the browser and is never sent to us or stored. Off whenever adding a voice is off (enrol.ts). At
 * most FOLLOW_PER_HOUR and FOLLOW_PER_DAY a user, and its full length is booked first in the same
 * ledger and under the same daily caps as a meeting's transcription (reserve_follow_spend, 0104),
 * never in pyannote's voice cap. Any refusal only means the page follows sentence by sentence
 * instead. Answers `{ token, wsUrl }` (connect to `${wsUrl}&token=${token}`) or `{ error }`.
 */
export async function POST(request: NextRequest) {
  // Only this site's own page, never another site with the cookies.
  if (crossSite(request.headers)) return fail("forbidden", 403);
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return fail("unauthenticated", 401);
  const env = getEnv();
  // The same condition as enrolVoice: no voice can be added, so nothing to follow.
  if (!env.PYANNOTE_API_KEY || env.PYANNOTE_USD_PER_VOICEPRINT === undefined || env.KILL_SWITCH) return fail("off", 503);

  const admin = supabaseAdmin();
  for (const [key, limit, seconds] of [
    [`voice-follow:${user.id}`, FOLLOW_PER_HOUR, 3600],
    [`voice-follow-day:${user.id}`, FOLLOW_PER_DAY, 86_400],
  ] as const) {
    const { data: allowed, error } = await admin.rpc("mcp_rate_take", { p_key: key, p_limit: limit, p_seconds: seconds });
    if (error) {
      console.error(`voice follow: rate: ${error.message}`.slice(0, 200));
      return fail("failed", 500);
    }
    if (allowed !== true) return fail("rate", 429);
  }
  // The dev/test fake costs nothing and books nothing.
  if (!devWsOverride()) {
    const { data: booked, error } = await admin.rpc("reserve_follow_spend", {
      p_seconds: FOLLOW_MAX_SECONDS,
      p_usd: (FOLLOW_MAX_SECONDS / 3600) * env.ELEVENLABS_USD_PER_HOUR,
      p_global_day_cap_secs: Math.floor(env.GLOBAL_DAILY_HOURS * 3600),
      p_global_usd_cap: env.GLOBAL_DAILY_USD,
    });
    if (error) {
      console.error(`voice follow: spend: ${error.message}`.slice(0, 200));
      return fail("failed", 500);
    }
    if (booked !== true) return fail("busy", 503);
  }

  let token: string;
  try {
    token = await mintToken(FOLLOW_MAX_SECONDS);
  } catch (e) {
    console.error(`voice follow: mint: ${(e as Error).message}`.slice(0, 300));
    return fail("failed", 502);
  }
  return NextResponse.json({ token, wsUrl: followWsUrl() }, { headers: noStore });
}
