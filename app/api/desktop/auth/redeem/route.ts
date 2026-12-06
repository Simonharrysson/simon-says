import { NextResponse, type NextRequest } from "next/server";
import { DESKTOP_APP_HEADER, looksLikeDesktopCode, REDEEM_LIMIT, rateTake, redeemDesktopCode } from "@/lib/desktop/auth";
import { validVerifier } from "@/lib/mcp/oauth";
import { appOrigin } from "@/lib/origin";
import { clientIp } from "@/lib/share/rate";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * The Mac app finishes its sign-in here (0103): it loads this route in its own window with a form
 * POST of `code` (from simonsays://auth?code=…) and `verifier` (the PKCE secret only it holds), so
 * the session cookies land in the app's cookie jar. The code is spent whatever happens. On success
 * the person gets a normal Supabase session (a server-side magic link, verified at once: no token
 * ever reaches a URL or a log) and goes to /hem. A refusal says so: on Hem (/hem?fel=app) when the
 * app is still signed in from before, else on the sign-in page (/login?fel=app).
 *
 * Only the app: it sends DESKTOP_APP_HEADER, which a cross-site form can't (that would sign a
 * browser in as someone else), and a browser's cross-site or same-site request is refused outright.
 * Limited per IP. Logs only the user id and the failure reason.
 */
export async function POST(request: NextRequest) {
  const origin = appOrigin();
  const to = (path: string) => NextResponse.redirect(`${origin}${path}`, { status: 303, headers: { "cache-control": "no-store" } });
  const failed = async (reason: string) => {
    console.warn("desktop: sign-in refused", JSON.stringify({ reason }));
    const signedIn = await createSupabaseServerClient()
      .then((db) => db.auth.getUser())
      .then(({ data }) => Boolean(data.user))
      .catch(() => false);
    return to(signedIn ? "/hem?fel=app" : "/login?fel=app");
  };

  const site = request.headers.get("sec-fetch-site");
  if (request.headers.get(DESKTOP_APP_HEADER) !== "1" || site === "cross-site" || site === "same-site") {
    return NextResponse.json({ error: "forbidden" }, { status: 403, headers: { "cache-control": "no-store" } });
  }

  const form = await request.formData().catch(() => null);
  const code = form?.get("code");
  const verifier = form?.get("verifier");
  if (!looksLikeDesktopCode(code) || typeof verifier !== "string" || !validVerifier(verifier)) return failed("shape");

  const admin = supabaseAdmin();
  try {
    if (!(await rateTake(admin, `desktop-redeem:ip:${clientIp(request.headers)}`, REDEEM_LIMIT.perIp, REDEEM_LIMIT.seconds))) return failed("rate");
    const res = await redeemDesktopCode(admin, code, verifier);
    if (!res.ok) return failed(res.reason);

    const { data: found, error: userError } = await admin.auth.admin.getUserById(res.userId);
    const email = found?.user?.email;
    if (userError || !email) return failed("user");
    const { data: link, error: linkError } = await admin.auth.admin.generateLink({ type: "magiclink", email });
    const tokenHash = link?.properties?.hashed_token;
    if (linkError || !tokenHash) return failed("link");

    // The per-request client: it writes the session cookies of this response (never the admin client).
    const supabase = await createSupabaseServerClient();
    const { data: verified, error: verifyError } = await supabase.auth.verifyOtp({ type: "magiclink", token_hash: tokenHash });
    if (verifyError || !verified.session || verified.user?.id !== res.userId) {
      await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
      console.warn("desktop: sign-in refused", JSON.stringify({ reason: "verify" }));
      return to("/login?fel=app");
    }
    console.info("desktop: signed in", JSON.stringify({ user: res.userId }));
    return to("/hem");
  } catch (err) {
    console.error(`desktop: redeem failed: ${(err as Error).message}`.slice(0, 200));
    return failed("error");
  }
}
