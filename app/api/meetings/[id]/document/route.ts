import { NextResponse, type NextRequest } from "next/server";
import { loadDocumentView } from "@/lib/document/load";
import { signalChannels } from "@/lib/realtime/topics";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

/**
 * The meeting's document (lib/document/model.ts), as the viewer may see it, with whether they may
 * edit it and (then) the org's people. The live page and the meeting page poll it. Members and
 * guests with a live grant (RLS); anyone else gets 404. `signals`: the secret topic to listen on
 * for changes (0099_realtime.sql), only after this read passed.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthenticated" }, { status: 401, headers: noStore });
  const view = await loadDocumentView(db, user.id, id);
  if (!view) return NextResponse.json({ error: "not_found" }, { status: 404, headers: noStore });
  return NextResponse.json({ ...view, signals: await signalChannels(id, user.id, { live: false }) }, { headers: noStore });
}
