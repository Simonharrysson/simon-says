import { NextResponse, type NextRequest } from "next/server";
import { isUuid } from "@/lib/db/ids";
import { memberRole } from "@/lib/db/orgs";
import type { ItemRole, NoteItemRow } from "@/lib/db/types";
import { liveNotes } from "@/lib/meetings/live-notes";
import { meetingTasks, taskMode } from "@/lib/notes/tasks";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: noStore });

/**
 * The live page's "Uppgifter" (concrete tasks): this meeting's own tasks with what each lacks,
 * (a meeting without a Doc: also its running notes, `notes`), and the förening's mode (`require`: the page asks, Avsluta asks to complete or dismiss).
 * `admin`: the user may turn the question off from the Avsluta dialog.
 * Any member; RLS (note_items_select, orgs) hides other föreningar's meetings.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return fail("unauthenticated", 401);
  if (!isUuid(id)) return fail("not_found", 404);
  const { data: meeting, error } = await supabase.from("meetings").select("id, org_id, doc_id, agenda_roles").eq("id", id).maybeSingle();
  if (error) throw new Error(`tasks: meeting: ${error.message}`);
  if (!meeting) return fail("not_found", 404);
  const [rows, org, role] = await Promise.all([
    supabase.from("note_items").select("*").eq("meeting_id", id),
    // "*": taskMode also reads the space kind once there is one (orgs.kind).
    supabase.from("orgs").select("*").eq("id", meeting.org_id).maybeSingle(),
    memberRole(supabase, meeting.org_id, user.id),
  ]);
  if (rows.error) throw new Error(`tasks: rows: ${rows.error.message}`);
  if (org.error) throw new Error(`tasks: org: ${org.error.message}`);
  return NextResponse.json(
    {
      mode: taskMode(org.data as { require_task_fields?: boolean; kind?: string } | null),
      tasks: meetingTasks((rows.data ?? []) as NoteItemRow[]),
      admin: role === "admin",
      // No Google Doc ("Ladda upp", 0074): the running notes themselves, for the live page.
      ...(meeting.doc_id ? {} : { notes: liveNotes((rows.data ?? []) as NoteItemRow[], (meeting.agenda_roles ?? null) as Record<string, ItemRole> | null) }),
    },
    { headers: noStore },
  );
}
