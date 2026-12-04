import { NextResponse } from "next/server";
import { getEnv } from "@/lib/env";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store, private" };

/**
 * What the browser needs to LISTEN for live signals (0100_realtime.sql) as the signed-in user:
 * the project URL, the public anon key and the user's current access token, so Realtime checks
 * the channel against the user's own RLS (realtime_may_listen). Never the refresh token (it stays
 * in the httpOnly cookie) and never a service key. The access token is short-lived; the page asks
 * again before it runs out. Same-origin only: no CORS headers, so another site cannot read it.
 */
export async function GET() {
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401, headers: noStore });
  // Validated above (getUser asks the auth server); the session is the one in the same cookie.
  const {
    data: { session },
  } = await db.auth.getSession();
  if (!session?.access_token || session.user?.id !== user.id) return NextResponse.json({ error: "unauthenticated" }, { status: 401, headers: noStore });
  const env = getEnv();
  return NextResponse.json(
    { url: env.SUPABASE_URL, anonKey: env.SUPABASE_ANON_KEY, token: session.access_token, expiresAt: session.expires_at ?? null },
    { headers: noStore },
  );
}
