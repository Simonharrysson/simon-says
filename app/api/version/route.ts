import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/**
 * Which deployment serves the site now (lib/ui/deployment.ts): the same build-time id the page's
 * code carries (next.config.ts `env`), so a tab can tell it runs older code. Never cached, never
 * pinned to the tab's deployment (a plain fetch, no x-deployment-id), no session needed.
 */
export function GET() {
  return NextResponse.json({ deployment: process.env.SS_DEPLOYMENT_ID ?? "" }, { headers: { "cache-control": "no-store" } });
}
