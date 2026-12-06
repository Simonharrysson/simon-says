import { NextResponse, type NextRequest } from "next/server";
import { desktopLink, MINT_LIMIT, mintDesktopCode, rateTake, validChallenge } from "@/lib/desktop/auth";
import { appOrigin } from "@/lib/origin";
import { clientIp } from "@/lib/share/rate";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });

/**
 * "Logga in i appen" (0103): the confirm page (/appen/logga-in) posts the app's PKCE challenge here
 * when the signed-in person presses the button. Answers `{ link }`: simonsays://auth?code=… with a
 * fresh one-time code (120 s, single use) bound to this user and challenge. Only from our own pages
 * (Origin must be the app's, and the browser's Sec-Fetch-Site, when sent, same-origin), only signed
 * in, limited per user and IP. The code is never logged.
 */
export async function POST(request: NextRequest) {
  const site = request.headers.get("sec-fetch-site");
  if (request.headers.get("origin") !== appOrigin() || (site !== null && site !== "same-origin")) return fail("origin_not_allowed", 403);

  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return fail("unauthenticated", 401);

  const body = (await request.json().catch(() => null)) as { challenge?: unknown } | null;
  const challenge = body?.challenge;
  if (typeof challenge !== "string" || !validChallenge(challenge)) return fail("bad_request", 400);

  const admin = supabaseAdmin();
  try {
    const { perUser, perIp, seconds } = MINT_LIMIT;
    const allowed = (await rateTake(admin, `desktop-mint:u:${user.id}`, perUser, seconds)) && (await rateTake(admin, `desktop-mint:ip:${clientIp(request.headers)}`, perIp, seconds));
    if (!allowed) return fail("rate_limited", 429);
    const code = await mintDesktopCode(admin, user.id, challenge);
    console.info("desktop: code minted", JSON.stringify({ user: user.id }));
    return NextResponse.json({ link: desktopLink(code) }, { headers: noStore });
  } catch (err) {
    console.error(`desktop: mint failed: ${(err as Error).message}`.slice(0, 200));
    return fail("failed", 500);
  }
}
