import { NextResponse, type NextRequest } from "next/server";
import { startDriveConsent } from "@/app/(app)/drive-consent-actions";
import { safeNextPath } from "@/lib/next-path";
import { appOrigin } from "@/lib/origin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * Google's consent for the person's own Drive (drive.file), started in the default browser for the
 * Mac app (which hands `/appen/drive?tillbaka=<path>` over: Google's pages can't run inside the
 * app). Signed out: the sign-in first, back here after. Back to `tillbaka` when done, as
 * startDriveConsent does for the web. Opening it only asks Google; nothing is granted without the
 * person's own consent there. Another site can't send people into it (Sec-Fetch-Site cross-site:
 * to Inställningar instead); the app's handoff opens it as a fresh browser visit ("none").
 */
export async function GET(request: NextRequest) {
  const origin = appOrigin();
  if (request.headers.get("sec-fetch-site") === "cross-site") return NextResponse.redirect(`${origin}/installningar`);
  const back = safeNextPath(request.nextUrl.searchParams.get("tillbaka"));
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return NextResponse.redirect(`${origin}/login?next=${encodeURIComponent(`/appen/drive?tillbaka=${encodeURIComponent(back)}`)}`);
  const { url } = await startDriveConsent(back);
  return NextResponse.redirect(url ?? `${origin}${back}`);
}
