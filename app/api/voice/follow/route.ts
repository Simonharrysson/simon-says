import { NextResponse, type NextRequest } from "next/server";
import { followWsUrl, devWsOverride, mintToken } from "@/lib/elevenlabs/token";
import { getEnv } from "@/lib/env";
import { crossSite } from "@/lib/origin";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { FOLLOW_MAX_SECONDS, FOLLOW_PER_HOUR } from "@/lib/voice/consent";
import { reserveVoiceSpend } from "@/lib/voice/spend";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });

/**
 * Konto → "Din röst": a single-use ElevenLabs realtime token, so the page can follow the words as
 * the signed-in user reads the sentences (lib/voice/follow.ts). Body `{ "lang": "sv" | "en" }`, the
 * page's language. The session closes after FOLLOW_MAX_SECONDS; the text stays in the browser and
 * is never sent to us or stored. At most FOLLOW_PER_HOUR a user, and its worst-case cost is booked
 * against the daily caps first (with the voice spend: it is part of adding a voice). Any refusal
 * only means the page follows sentence by sentence instead. Answers `{ token, wsUrl }` (connect to
 * `${wsUrl}&token=${token}`) or `{ error }`.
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
  if (env.KILL_SWITCH) return fail("off", 503);
  const body = (await request.json().catch(() => null)) as { lang?: unknown } | null;
  const lang = body?.lang;
  if (lang !== "sv" && lang !== "en") return fail("bad_request", 400);

  const { data: allowed, error } = await supabaseAdmin().rpc("mcp_rate_take", { p_key: `voice-follow:${user.id}`, p_limit: FOLLOW_PER_HOUR, p_seconds: 3600 });
  if (error) {
    console.error(`voice follow: rate: ${error.message}`.slice(0, 200));
    return fail("failed", 500);
  }
  if (allowed !== true) return fail("rate", 429);
  // The dev/test fake costs nothing and books nothing.
  if (!devWsOverride() && !(await reserveVoiceSpend(null, (FOLLOW_MAX_SECONDS / 3600) * env.ELEVENLABS_USD_PER_HOUR))) return fail("busy", 503);

  let token: string;
  try {
    token = await mintToken(FOLLOW_MAX_SECONDS);
  } catch (e) {
    console.error(`voice follow: mint: ${(e as Error).message}`.slice(0, 300));
    return fail("failed", 502);
  }
  return NextResponse.json({ token, wsUrl: followWsUrl(lang) }, { headers: noStore });
}
