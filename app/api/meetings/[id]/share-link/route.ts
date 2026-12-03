import { NextResponse, type NextRequest } from "next/server";
import { createShareLink, revokeShareLink, type ShareResult } from "@/lib/share/links";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

/**
 * The meeting's read-only share link (0094). POST: "Dela läsbar länk" (the live link, made now when
 * there is none) → `{ url }`. DELETE: "Sluta dela" (the link stops working at once) → `{ url: null }`.
 * Anyone who may edit the protocol (lib/document/rules.ts canShareDocument); a guest, an outsider
 * or a meeting they can't see: 404, alike.
 */
async function handle(id: string, run: typeof createShareLink): Promise<NextResponse> {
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
  return NextResponse.json({ url: res.url }, { headers: noStore });
}

export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return handle((await params).id, createShareLink);
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return handle((await params).id, revokeShareLink);
}
