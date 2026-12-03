import { NextResponse, type NextRequest } from "next/server";
import { createShareLink, revokeShareLink, type ShareResult } from "@/lib/share/links";
import { appOrigin } from "@/lib/origin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

/**
 * The meeting's read-only share link (0092). POST: "Dela läsbar länk" (the live link, made now when
 * there is none, or a new one replacing a link that can't be read back). DELETE: "Sluta dela" (the
 * link stops working at once). Both answer `{ shared, url, canCreate }`. Only from the app's own
 * pages (Origin must be the app's: 403 otherwise). Anyone who may share (lib/share/links.ts); a
 * guest, an outsider or a meeting they can't see: 404, alike.
 */
async function handle(request: NextRequest, id: string, run: typeof createShareLink): Promise<NextResponse> {
  if (request.headers.get("origin") !== appOrigin()) return NextResponse.json({ error: "origin_not_allowed" }, { status: 403, headers: noStore });
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401, headers: noStore });
  let res: ShareResult;
  try {
    res = await run(db, user.id, id);
  } catch (err) {
    console.error(`share-link: ${(err as Error).message}`.slice(0, 200));
    return NextResponse.json({ error: "failed" }, { status: 500, headers: noStore });
  }
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: 404, headers: noStore });
  return NextResponse.json({ shared: res.shared, url: res.url, canCreate: res.canCreate }, { headers: noStore });
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return handle(request, (await params).id, createShareLink);
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return handle(request, (await params).id, revokeShareLink);
}
