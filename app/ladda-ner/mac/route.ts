import { NextResponse } from "next/server";
import { latestMacRelease } from "@/lib/desktop-download";

/**
 * "Ladda ner för Mac": a 302 to the newest arm64 DMG in the update feed (lib/desktop-download.ts
 * reads it at most every 5 minutes and accepts only our own Blob store). When the feed can't be
 * read, the calm error page at /ladda-ner?fel=1 instead of a broken download.
 */
export async function GET(request: Request) {
  const release = await latestMacRelease();
  const to = release ? release.dmgUrl : new URL("/ladda-ner?fel=1", request.url).toString();
  return NextResponse.redirect(to, { status: 302, headers: { "cache-control": "no-store" } });
}
