import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { OAuth2Client } from "google-auth-library";
import { propagateDone } from "@/lib/agenda/followup";
import type { ItemRole, MeetingRow, NoteItemRow } from "@/lib/db/types";
import { isUuid } from "@/lib/db/ids";
import { readNotesTab, type NotesTab } from "@/lib/docs/notes";
import { profileFor } from "@/lib/formats/store";
import { getGoogleAuth } from "@/lib/google/client";
import { driveSubOf, orgDriveClient } from "@/lib/google/drive-account";
import { docsApi, writeWithRevisionGuard, type DocsRequest } from "@/lib/google/docs";
import { propagateForward } from "@/lib/home/complete";
import { ownerLabel, resolveOwner } from "@/lib/people/roles";
import { isDocless } from "@/lib/privat/docless";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { testPeople, usesTestPeople } from "@/lib/testmeeting/fixture";
import { applyLineOp } from "./apply";
import { planDocEdit } from "./doc-write";
import type { HomePerson } from "@/lib/home/tasks";
import { canEditDocument, mayTickRow } from "./rules";
import type { EditResult, LineOp } from "./ops";

// One line edit from the meeting's document (PATCH /api/meetings/<id>/lines). Checked as the user
// (their own client: RLS shows the meeting only to who may see it; the role decides, a guest or an
// outsider gets not_found), written by the server: first into the Google Doc through the notes
// writer (lib/document/doc-write.ts, revision-guarded, with the grant that made the Doc), then the
// rows, marked as a person's edit (edited_at: never overwritten by the engine or the tick's save).
// A Doc write that fails leaves everything as it was (the two never disagree). Last write wins per line.

export interface EditDeps {
  admin: () => SupabaseClient;
  getAuth: (userId: string) => Promise<OAuth2Client>;
  getOrgAuth?: (orgId: string, driveAccountSub: string) => Promise<OAuth2Client>;
  readTab: (auth: OAuth2Client, docId: string, tabId: string) => Promise<NotesTab>;
  batchUpdate: (auth: OAuth2Client, docId: string, requests: DocsRequest[], revisionId: string) => Promise<void>;
  now?: () => Date;
}

export const defaultEditDeps: EditDeps = {
  admin: supabaseAdmin,
  getAuth: getGoogleAuth,
  getOrgAuth: orgDriveClient,
  readTab: readNotesTab,
  batchUpdate: async (auth, docId, requests, revisionId) => {
    await docsApi(auth).documents.batchUpdate({ documentId: docId, requestBody: { requests, writeControl: { requiredRevisionId: revisionId } } });
  },
};

/** Agenda keys of the meeting with their roles (section ranges, roles, outline). */
function anchorsOf(meeting: MeetingRow): Record<string, ItemRole | undefined> {
  const out: Record<string, ItemRole | undefined> = {};
  for (const k of Object.keys(meeting.section_ranges ?? {})) if (k.startsWith("ag-")) out[k] = meeting.agenda_roles?.[k];
  for (const [k, v] of Object.entries(meeting.agenda_roles ?? {})) if (k.startsWith("ag-")) out[k] = v;
  for (const o of meeting.agenda_outline ?? []) if (o?.key?.startsWith("ag-")) out[o.key] = meeting.agenda_roles?.[o.key] ?? o.role;
  return out;
}

export async function editLine(db: SupabaseClient, userId: string, meetingId: string, op: LineOp, deps: EditDeps = defaultEditDeps): Promise<EditResult> {
  if (!isUuid(meetingId)) return { ok: false, error: "not_found" };
  const { data: m, error: e1 } = await db.from("meetings").select("*").eq("id", meetingId).maybeSingle();
  if (e1) throw new Error(`editLine: meeting: ${e1.message}`);
  if (!m) return { ok: false, error: "not_found" };
  const meeting = m as MeetingRow;
  const [{ data: org, error: e2 }, { data: member, error: e3 }] = await Promise.all([
    db.from("orgs").select("id, kind").eq("id", meeting.org_id).maybeSingle(),
    db.from("org_members").select("role").eq("org_id", meeting.org_id).eq("user_id", userId).maybeSingle(),
  ]);
  if (e2 || e3) throw new Error(`editLine: ${(e2 ?? e3)!.message}`);
  // A guest (0067) can read the meeting but never edit it; to them, as to anyone else, it isn't there.
  const role = (member?.role as string | undefined) ?? null;
  const isStarter = meeting.started_by === userId;
  if (!org || !canEditDocument({ role, orgKind: org.kind as string, isStarter })) return { ok: false, error: "not_found" };

  const admin = deps.admin();
  const [{ data: rowData, error: e4 }, { data: peopleData, error: e5 }] = await Promise.all([
    admin.from("note_items").select("*").eq("meeting_id", meetingId),
    admin.from("people").select("id, org_id, name, role, member_user_id").eq("org_id", meeting.org_id),
  ]);
  if (e4 || e5) throw new Error(`editLine: ${(e4 ?? e5)!.message}`);
  const rows = (rowData ?? []) as NoteItemRow[];
  const people = (peopleData ?? []) as HomePerson[];
  const docless = isDocless(meeting);
  // A template's format, with or without a Doc (PR D: the outline's items are the anchors).
  const format = meeting.layout === "format";
  const profile = await profileFor(meeting);
  const now = (deps.now ?? (() => new Date()))().toISOString();

  const applied = applyLineOp(rows, op, {
    meetingId,
    userId,
    now,
    people,
    anchors: anchorsOf(meeting),
    tasksSection: Boolean(profile.tasksSection),
    format,
    testPeople: usesTestPeople(meeting),
  });
  if (!applied.ok) return applied;
  // The same add again (a retry): it is there already.
  if (!applied.after.length) return { ok: true, ...(applied.id ? { id: applied.id } : {}) };

  // A tick: the one rule (lib/document/rules.ts), decided on the task itself (not its copy).
  if (op.op === "done") {
    const primary = applied.after[0];
    const may = mayTickRow(primary, {
      mayEdit: true,
      live: meeting.status === "live",
      privat: org.kind === "privat",
      isAdmin: role === "admin",
      isStarter,
      userId,
      orgId: meeting.org_id,
      people,
    });
    if (!may) return { ok: false, error: "forbidden" };
  }

  // The rows first, then the Doc: a Doc write that fails puts the rows back, so the two never
  // disagree; a retried add (same id) is then a fresh one, or a no-op once it landed.
  const save = async (out: NoteItemRow[]) => {
    const { error } = await admin.from("note_items").upsert(out, { onConflict: "meeting_id,id" });
    if (error) throw new Error(`editLine: save: ${error.message}`);
  };
  const rollback = async () => {
    const added = applied.after.filter((r) => !applied.before.some((b) => b.id === r.id)).map((r) => r.id);
    if (applied.before.length) await save(applied.before);
    if (added.length) {
      const { error } = await admin.from("note_items").delete().eq("meeting_id", meetingId).in("id", added);
      if (error) throw new Error(`editLine: rollback: ${error.message}`);
    }
  };
  await save(applied.after);

  if (!docless && meeting.notes_tab_id) {
    const written = await writeToDoc(meeting, rows, applied.before, applied.after, people, profile, deps).catch((err) => {
      console.error(`editLine ${meetingId}: Doc not written: ${(err as Error).message}`.slice(0, 300));
      return null;
    });
    if (!written || !written.ok) {
      await rollback();
      return written ?? { ok: false, error: "doc_failed" };
    }
    // Where it sits in the Doc now; a fresh edit time, so a tick that read the rows before this
    // save can't put the old bookkeeping back (0091 save_note_rows).
    const later = new Date(Math.max(Date.now(), Date.parse(now) + 1)).toISOString();
    await save(written.rows.map((r) => ({ ...r, edited_at: later })));
  }

  // Ticked done after the meeting: the tasks it was carried from, and later copies, close too (as Mina uppgifter).
  if (op.op === "done" && op.done && meeting.status !== "live" && !meeting.is_test) {
    try {
      const out = applied.after;
      await propagateDone(out, meeting.org_id, false, admin);
      const primary = out.find((r) => !r.copy_of && !r.id.endsWith("-t")) ?? out[0];
      await propagateForward(meetingId, primary.id, meeting.org_id, admin);
    } catch (err) {
      console.error(`editLine ${meetingId}: done not carried: ${(err as Error).message}`.slice(0, 300));
    }
  }
  return { ok: true, ...(applied.id ? { id: applied.id } : {}) };
}

async function writeToDoc(
  meeting: MeetingRow,
  rows: NoteItemRow[],
  before: NoteItemRow[],
  after: NoteItemRow[],
  people: HomePerson[],
  profile: Awaited<ReturnType<typeof profileFor>>,
  deps: EditDeps,
): Promise<{ ok: true; rows: NoteItemRow[] } | { ok: false; error: "doc_line_not_ours" }> {
  // The grant that made the Doc, like the tick: the förening's Drive account (0070), else the starter's.
  const orgSub = await driveSubOf("meetings", meeting.id, deps.admin());
  if (!meeting.started_by && !orgSub) throw new Error("no grant for the Doc");
  const auth = orgSub ? await (deps.getOrgAuth ?? orgDriveClient)(meeting.org_id, orgSub) : await deps.getAuth(meeting.started_by!);
  const labelPeople = usesTestPeople(meeting) ? testPeople(meeting.org_id) : people;
  const groupBy = profile.tasksSection?.groupBy ?? "person";
  const opts = { format: { profile, ownerLabel: (owner: string) => ownerLabel(resolveOwner(owner, labelPeople), owner, groupBy) } };
  const { value } = await writeWithRevisionGuard(
    () => deps.readTab(auth, meeting.doc_id, meeting.notes_tab_id),
    async (tab) => {
      const res = planDocEdit(meeting, tab, rows, before, after, opts);
      if (res.ok && res.plan.requests.length) await deps.batchUpdate(auth, meeting.doc_id, res.plan.requests, tab.revisionId);
      return res;
    },
  );
  return value.ok ? { ok: true, rows: value.plan.rows } : value;
}
