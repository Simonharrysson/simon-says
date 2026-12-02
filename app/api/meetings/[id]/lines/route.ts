import { NextResponse, type NextRequest } from "next/server";
import { editLine } from "@/lib/document/edit";
import { parseLineOp } from "@/lib/document/ops";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";
// A Doc write (read, batchUpdate, retried on a revision conflict) happens inline.
export const maxDuration = 60;

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });

const STATUS = { not_found: 404, bad_request: 400, forbidden: 403, not_editable: 409, doc_line_not_ours: 409, doc_failed: 503 } as const;

/**
 * One line edit of the meeting's document (lib/document/ops.ts): change a line's words, add a line
 * under an item, tick a task, set its owner or due date, delete a line. A member of the org only
 * (the rule for the Doc and the speaker names); a guest, an outsider or another org gets 404.
 * The line is a person's from then on: the notes engine never rewrites or removes it.
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return fail("unauthenticated", 401);
  const op = parseLineOp(await request.json().catch(() => null));
  if (!op) return fail("bad_request", 400);
  const res = await editLine(db, user.id, id, op);
  if (!res.ok) return fail(res.error, res.error === "failed" ? 500 : STATUS[res.error]);
  return NextResponse.json({ ok: true, ...(res.id ? { id: res.id } : {}) }, { headers: noStore });
}
