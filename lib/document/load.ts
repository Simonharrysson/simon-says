import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MeetingRow, NoteItemRow } from "@/lib/db/types";
import { isUuid } from "@/lib/db/ids";
import { profileFor } from "@/lib/formats/store";
import { canRunMeeting, type OrgRole } from "@/lib/meetings/access";
import { buildDocument, type MeetingDocument } from "./model";

// Reading a meeting's document for the page (GET /api/meetings/<id>/document, the meeting page).
// As the viewer: RLS decides who sees the meeting and its lines (members; a guest with a live
// grant, read-only). Who may edit is the rule for the Doc and the speaker names: a member of the
// org (admin or member), never a guest, never in Privat (lib/meetings/access.ts canRunMeeting).

export interface DocumentView {
  doc: MeetingDocument;
  /** The org's people (for "Vem"), only for someone who may edit. */
  people: { id: string; name: string }[];
  canEdit: boolean;
}

/** The meeting columns the document needs. */
export const DOC_MEETING_COLUMNS =
  "id, org_id, started_at, ended_at, title, status, is_test, agenda_doc, layout, format_profile_id, agenda_outline, agenda_labels, agenda_roles, doc_id, notes_tab_id, started_by, drive_account_sub";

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
>;

/** May this role edit a meeting of an org of this kind? */
export function canEditDocument(role: OrgRole | string | null, orgKind: string | null | undefined): boolean {
  return orgKind !== "privat" && canRunMeeting(role === "admin" || role === "member" ? role : null);
}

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
  const canEdit = canEditDocument((member.data?.role as string | undefined) ?? null, (org.data?.kind as string | undefined) ?? null);
  // People only for an editor (a guest sees names as written, never the org's list).
  const people = canEdit ? await db.from("people").select("id, name, role").eq("org_id", m.org_id).order("name") : { data: [], error: null };
  if (people.error) throw new Error(`document: people: ${people.error.message}`);
  const profile = await profileFor(m);
  const doc = buildDocument({
    meeting: m,
    rows: (rows.data ?? []) as NoteItemRow[],
    profile,
    people: (people.data ?? []) as { id: string; name: string; role: string | null }[],
  });
  return { doc, people: ((people.data ?? []) as { id: string; name: string }[]).map((p) => ({ id: p.id, name: p.name })), canEdit };
}
