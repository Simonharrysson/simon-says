import { NextResponse, type NextRequest } from "next/server";
import { retryGoogleExport } from "@/lib/export/google";
import { docUrl } from "@/lib/ui/meetings";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
// The export writes one Doc (create, read, one batchUpdate) inline.
export const maxDuration = 60;

const noStore = { "cache-control": "no-store" };

/**
 * "Kunde inte spara i Google Docs · Försök igen" (0094): the one export again, after a failed one.
 * Only the meeting id is taken from the request; the org, its folder and its Drive account are the
 * meeting's own (lib/export/google.ts). A guest, an outsider or another org gets 404.
 */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401, headers: noStore });
  const res = await retryGoogleExport(db, user.id, id);
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: res.error === "not_found" ? 404 : 409, headers: noStore });
  return NextResponse.json({ status: res.status, url: res.docId ? docUrl(res.docId) : null }, { headers: noStore });
}
