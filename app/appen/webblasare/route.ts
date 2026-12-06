import { NextResponse, type NextRequest } from "next/server";
import { safeNextPath } from "@/lib/next-path";
import { appOrigin } from "@/lib/origin";

export const dynamic = "force-dynamic";

/**
 * The Mac app's "open this page in the browser" link (lib/desktop/app-bridge.ts): the app never
 * loads it, it opens `till` in the default browser instead. Opened in a browser, it just goes
 * there (a safe same-site path only).
 */
export function GET(request: NextRequest) {
  return NextResponse.redirect(`${appOrigin()}${safeNextPath(request.nextUrl.searchParams.get("till"))}`);
}
