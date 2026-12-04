import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MeetingRow, NoteItemRow } from "@/lib/db/types";
import { isUuid } from "@/lib/db/ids";
import { profileFor } from "@/lib/formats/store";
import type { HomePerson } from "@/lib/home/tasks";
import { isCopy } from "@/lib/meetings/summary";
import { buildDocument, lineKind, type MeetingDocument } from "./model";
import { canEditDocument, mayTickRow } from "./rules";
import type { SignalChannels } from "@/lib/realtime/topics";

export { canEditDocument };

// Reading a meeting's document for the page (GET /api/meetings/<id>/document, the meeting page).
// As the viewer: RLS decides who sees the meeting and its lines (members; a guest with a live
// grant, read-only). Who may edit and tick: lib/document/rules.ts (a member, never a guest; in
// Privat its owner; after the meeting a task is ticked by its owner or an admin).

export interface DocumentView {
  doc: MeetingDocument;
  /** The org's people (for "Vem"), only for someone who may edit. */
  people: { id: string; name: string }[];
  canEdit: boolean;
  /** Task lines (ids, copies too) this editor may not tick: the page shows their box read-only. */
  untickable: string[];
  /** Where to listen for changes (0100_realtime.sql): added by the route/page after this read passed. */
  signals?: SignalChannels | null;
}

/** The meeting columns the document needs. */
export const DOC_MEETING_COLUMNS =
  "id, org_id, started_at, ended_at, title, status, is_test, agenda_doc, layout, format_profile_id, agenda_outline, agenda_labels, agenda_roles, doc_id, notes_tab_id, started_by, drive_account_sub, section_ranges";

export type DocMeetingRow = Pick<
  MeetingRow,
  | "id"
  | "org_id"
  | "started_at"
  | "ended_at"
  | "title"
  | "status"
  | "is_test"
  | "agenda_doc"
  | "layout"
  | "format_profile_id"
  | "agenda_outline"
  | "agenda_labels"
  | "agenda_roles"
  | "doc_id"
  | "notes_tab_id"
  | "started_by"
  | "drive_account_sub"
  | "section_ranges"
>;

/** The document as `userId` may see it, or null (not found for them). `db` is the viewer's own client. */
export async function loadDocumentView(db: SupabaseClient, userId: string, meetingId: string): Promise<DocumentView | null> {
  if (!isUuid(meetingId)) return null;
  const { data: meeting, error } = await db.from("meetings").select(DOC_MEETING_COLUMNS).eq("id", meetingId).maybeSingle();
  if (error) throw new Error(`document: meeting: ${error.message}`);
  if (!meeting) return null;
  const m = meeting as unknown as DocMeetingRow;
  const [rows, org, member] = await Promise.all([
    db.from("note_items").select("*").eq("meeting_id", meetingId),
    db.from("orgs").select("id, kind").eq("id", m.org_id).maybeSingle(),
    db.from("org_members").select("role").eq("org_id", m.org_id).eq("user_id", userId).maybeSingle(),
  ]);
  if (rows.error || org.error || member.error) throw new Error(`document: ${(rows.error ?? org.error ?? member.error)!.message}`);
  const role = (member.data?.role as string | undefined) ?? null;
  const orgKind = (org.data?.kind as string | undefined) ?? null;
  const isStarter = m.started_by === userId;
  const canEdit = canEditDocument({ role, orgKind, isStarter });
  // People only for an editor (a guest sees names as written, never the org's list).
  const people = canEdit ? await db.from("people").select("id, org_id, name, role, member_user_id").eq("org_id", m.org_id).order("name") : { data: [], error: null };
  if (people.error) throw new Error(`document: people: ${people.error.message}`);
  const profile = await profileFor(m);
  const userNames = Object.fromEntries(
    ((people.data ?? []) as { name: string; member_user_id?: string | null }[]).filter((p) => p.member_user_id).map((p) => [p.member_user_id!, p.name]),
  );
  const doc = buildDocument({
    userNames,
    meeting: m,
    rows: (rows.data ?? []) as NoteItemRow[],
    profile,
    people: (people.data ?? []) as { id: string; name: string; role: string | null }[],
  });
  const all = (rows.data ?? []) as NoteItemRow[];
  const tickCtx = {
    mayEdit: canEdit,
    live: m.status === "live",
    privat: orgKind === "privat",
    isAdmin: role === "admin",
    isStarter,
    userId,
    orgId: m.org_id,
    people: (people.data ?? []) as HomePerson[],
  };
  // A copy in the tasks section ticks with its task: the task's owner decides.
  const primary = (r: NoteItemRow) => (isCopy(r) ? (all.find((x) => x.id === (r.copy_of ?? r.id.slice(0, -2))) ?? r) : r);
  const untickable = canEdit ? all.filter((r) => lineKind(r) === "task" && !mayTickRow(primary(r), tickCtx)).map((r) => r.id) : [];
  return { doc, people: ((people.data ?? []) as { id: string; name: string }[]).map((p) => ({ id: p.id, name: p.name })), canEdit, untickable };
}
