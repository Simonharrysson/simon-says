import "server-only";
import type { OAuth2Client } from "google-auth-library";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MeetingRow, NoteItemRow, OrgRow } from "@/lib/db/types";
import { isUuid } from "@/lib/db/ids";
import { buildDocument } from "@/lib/document/model";
import { canEditDocument } from "@/lib/document/rules";
import { DOC_MEETING_COLUMNS } from "@/lib/document/load";
import { writableFolder } from "@/lib/docs/create";
import { profileFor } from "@/lib/formats/store";
import { docsApi, driveApi, ALL_DRIVES, type DocsRequest } from "@/lib/google/docs";
import { orgDriveAccount, orgDriveClient } from "@/lib/google/drive-account";
import { chooseCreationAccount } from "@/lib/google/drive-account-rules";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { protocolParagraphs, protocolRequests } from "./google-doc";
import { exportState } from "./google-state";

export { exportState, STALE_EXPORT_MS } from "./google-state";

// "Spara i Google Docs" (PR D, 0094): when an org has it on, a meeting's final protocol is copied
// ONCE into a new Doc in the org's meeting folder, after the meeting ended. A one-time export, never
// a live Doc (never meetings.doc_id). Best effort: a failure never changes how the meeting ended;
// the meeting page says "Kunde inte spara i Google Docs · Försök igen" (google_export_status failed).
//
// Security: the only input is the meeting id. The org, its folder and the token are all resolved
// server-side from that meeting's own org row: the org's own Drive account (0070), and only while
// it is connected to exactly that org's meeting folder (chooseCreationAccount). Never the starter's
// or any other person's grant, never another folder: one org's protocol can't land in another org's
// Drive, nor in anyone's personal Drive. A meeting for a group or a Privat möte (who may see it is
// narrower than the folder's sharing) and a Testmöte are never exported. One Doc per meeting: the
// atomic claim (claim_google_export), and a half-written Doc is trashed before the claim fails.

export type GoogleExportResult =
  | "done"
  /** Nothing to do: the setting is off, the meeting is not one that is exported, or already exported. */
  | "skipped"
  /** Another attempt holds the claim (or it was exported meanwhile). */
  | "busy"
  | "failed";

export type GoogleExportFailure = "no_drive" | "no_folder" | "google";

export interface GoogleExportDeps {
  admin: () => SupabaseClient;
  /** The org's Drive account client, only for the org's own account (lib/google/drive-account.ts). */
  orgAuth: (orgId: string, sub: string) => Promise<OAuth2Client>;
  driveAccount: typeof orgDriveAccount;
  writableFolder: typeof writableFolder;
  createDoc: (auth: OAuth2Client, folder: { id: string; sharedDrive: boolean }, name: string) => Promise<string>;
  writeDoc: (auth: OAuth2Client, docId: string, requests: (tabId: string) => DocsRequest[]) => Promise<void>;
  trashDoc: (auth: OAuth2Client, docId: string) => Promise<void>;
}

const DOC_MIME = "application/vnd.google-apps.document";
/** Marks a Doc as an export (not a live meeting Doc: lib/agenda/candidates.ts MEETING_DOC_TAG). */
const EXPORT_TAG = { simonSaysExport: "1" } as const;

export const defaultGoogleExportDeps: GoogleExportDeps = {
  admin: supabaseAdmin,
  orgAuth: orgDriveClient,
  driveAccount: orgDriveAccount,
  writableFolder,
  createDoc: async (auth, folder, name) => {
    const res = await driveApi(auth).files.create({
      requestBody: { name, mimeType: DOC_MIME, parents: [folder.id], appProperties: { ...EXPORT_TAG }, ...(folder.sharedDrive ? {} : { writersCanShare: false }) },
      fields: "id",
      ...ALL_DRIVES,
    });
    if (!res.data.id) throw new Error("google export: new Doc has no id");
    return res.data.id;
  },
  writeDoc: async (auth, docId, requests) => {
    const docs = docsApi(auth);
    const doc = (await docs.documents.get({ documentId: docId, includeTabsContent: true })).data;
    const tabId = doc.tabs?.[0]?.tabProperties?.tabId;
    if (!tabId) throw new Error("google export: new Doc has no tab");
    const reqs = requests(tabId);
    if (reqs.length) await docs.documents.batchUpdate({ documentId: docId, requestBody: { requests: reqs } });
  },
  trashDoc: async (auth, docId) => {
    await driveApi(auth).files.update({ fileId: docId, requestBody: { trashed: true }, ...ALL_DRIVES });
  },
};

type ExportMeetingRow = Pick<MeetingRow, "id" | "org_id" | "status" | "doc_id" | "is_test" | "google_export_status" | "google_export_doc_id"> & {
  /** The tree (0050/0054): the group the meeting is for, and "Privat möte". */
  group_id?: string | null;
  private?: boolean | null;
};

/** Whether this meeting of this org is one the export copies (before any claim). Pure. */
export function exportable(
  meeting: ExportMeetingRow,
  org: Pick<OrgRow, "id" | "kind" | "google_export">,
): boolean {
  if (org.google_export !== true || org.kind === "privat") return false;
  if (meeting.org_id !== org.id) return false;
  if (meeting.status !== "done" || meeting.is_test) return false;
  // A meeting with its own (live, pre-PR D) Doc has it already.
  if (meeting.doc_id) return false;
  // Narrower than the folder's sharing: never copied into it.
  if (meeting.group_id || meeting.private) return false;
  return meeting.google_export_status !== "done";
}

/** The time one export needs at most (Drive create, Docs read and write): less left, it waits for "Försök igen". */
export const EXPORT_MIN_MS = 25_000;

/**
 * Export one meeting (the end flow after the status is done, and "Försök igen"). Never throws for
 * Google: a failure is stored as `failed` (the page offers a retry). Only a failing database read
 * throws.
 */
export async function exportMeetingToGoogle(
  meetingId: string,
  deps: GoogleExportDeps = defaultGoogleExportDeps,
  opts: { deadlineAt?: Date } = {},
): Promise<GoogleExportResult> {
  if (!isUuid(meetingId)) return "skipped";
  const db = deps.admin();
  const { data: m, error } = await db.from("meetings").select(`${DOC_MEETING_COLUMNS}, group_id, private, google_export_status, google_export_doc_id`).eq("id", meetingId).maybeSingle();
  if (error) throw new Error(`google export: meeting: ${error.message}`);
  if (!m) return "skipped";
  const meeting = m as unknown as ExportMeetingRow & Parameters<typeof buildDocument>[0]["meeting"] & { format_profile_id: string | null };
  const { data: o, error: orgError } = await db.from("orgs").select("id, name, kind, google_export, meeting_folder_id").eq("id", meeting.org_id).maybeSingle();
  if (orgError) throw new Error(`google export: org: ${orgError.message}`);
  const org = o as (Pick<OrgRow, "id" | "name" | "kind" | "google_export" | "meeting_folder_id">) | null;
  if (!org || !exportable(meeting, org)) return "skipped";

  const { data: claimed, error: claimError } = await db.rpc("claim_google_export", { p_meeting_id: meetingId });
  if (claimError) throw new Error(`google export: claim: ${claimError.message}`);
  if (claimed !== true) return "busy";

  const fail = async (why: GoogleExportFailure | "no_time", detail?: string): Promise<GoogleExportResult> => {
    // Ids and the reason only: never the protocol's text.
    console.warn(`google export ${meetingId}: ${why}${detail ? `: ${detail}`.slice(0, 200) : ""}`);
    const { error: e } = await db.from("meetings").update({ google_export_status: "failed", google_export_doc_id: null }).eq("id", meetingId).eq("google_export_status", "pending");
    if (e) console.error(`google export ${meetingId}: marking failed: ${e.message}`);
    return "failed";
  };
  // Never start a write the function may be killed in the middle of: "Försök igen" does it instead.
  if (opts.deadlineAt && opts.deadlineAt.getTime() - Date.now() < EXPORT_MIN_MS) return fail("no_time");
  // A Doc an attempt that died mid-write left behind (its id is stored as soon as it exists).
  const { data: claimRow, error: claimReadError } = await db.from("meetings").select("google_export_doc_id").eq("id", meetingId).maybeSingle();
  if (claimReadError) return fail("google", claimReadError.message);
  const leftover = ((claimRow as { google_export_doc_id?: string | null } | null)?.google_export_doc_id ?? null) || null;

  // The org's own folder and the org's own account, connected to exactly that folder.
  const folderId = org.meeting_folder_id ?? null;
  if (!folderId) return fail("no_folder");
  let account;
  try {
    account = await deps.driveAccount(org.id);
  } catch (err) {
    return fail("google", (err as Error).message);
  }
  const choice = chooseCreationAccount(account, folderId);
  if (choice.use !== "org") return fail("no_drive");

  let auth: OAuth2Client;
  let docId: string | null = null;
  try {
    auth = await deps.orgAuth(org.id, choice.sub);
    // Made by the org's account (the same one: only it may write there): never two Docs.
    if (leftover) await deps.trashDoc(auth, leftover).catch((e: Error) => console.error(`google export ${meetingId}: trash leftover: ${e.message}`.slice(0, 200)));
    const folder = await deps.writableFolder(auth, folderId);
    if (!folder) return fail("no_folder");
    const [rows, people] = await Promise.all([
      db.from("note_items").select("*").eq("meeting_id", meetingId),
      db.from("people").select("id, org_id, name, role, member_user_id").eq("org_id", org.id),
    ]);
    if (rows.error || people.error) throw new Error(`google export: ${(rows.error ?? people.error)!.message}`);
    const peopleRows = (people.data ?? []) as { id: string; name: string; role: string | null; member_user_id?: string | null }[];
    const doc = buildDocument({
      meeting,
      rows: (rows.data ?? []) as NoteItemRow[],
      profile: await profileFor(meeting),
      people: peopleRows,
      userNames: Object.fromEntries(peopleRows.filter((p) => p.member_user_id).map((p) => [p.member_user_id!, p.name])),
    });
    const paragraphs = protocolParagraphs(doc, { name: org.name });
    docId = await deps.createDoc(auth, folder, paragraphs[0]?.text ?? "Möte");
    // Its id at once, still pending: an attempt that dies now leaves the next one a Doc to trash.
    const { error: idError } = await db.from("meetings").update({ google_export_doc_id: docId }).eq("id", meetingId).eq("google_export_status", "pending");
    if (idError) throw new Error(`save doc id: ${idError.message}`);
    await deps.writeDoc(auth, docId, (tabId) => protocolRequests(tabId, paragraphs));
  } catch (err) {
    // A half-written Doc never stays: the retry makes a new one (one Doc per meeting).
    if (docId) await deps.trashDoc(auth!, docId).catch((e: Error) => console.error(`google export ${meetingId}: trash: ${e.message}`.slice(0, 200)));
    return fail("google", (err as Error).message);
  }

  const { error: doneError } = await db
    .from("meetings")
    .update({ google_export_status: "done", google_export_doc_id: docId, google_export_at: new Date().toISOString() })
    .eq("id", meetingId)
    .eq("google_export_status", "pending");
  if (doneError) {
    // The Doc exists but isn't recorded: trash it, so a retry can't leave two.
    await deps.trashDoc(auth, docId).catch((e: Error) => console.error(`google export ${meetingId}: trash: ${e.message}`.slice(0, 200)));
    return fail("google", doneError.message);
  }
  return "done";
}

/**
 * "Försök igen" on the meeting page: anyone who may edit the protocol (a member, never a guest),
 * only after a failed export. Checked as the user (their own client: RLS shows the meeting only to
 * who may see it); the export itself is the server's, from the meeting id alone.
 */
export async function retryGoogleExport(
  db: SupabaseClient,
  userId: string,
  meetingId: string,
  deps: GoogleExportDeps = defaultGoogleExportDeps,
): Promise<{ ok: true; status: "done" | "failed" | "pending"; docId: string | null } | { ok: false; error: "not_found" | "not_failed" }> {
  if (!isUuid(meetingId)) return { ok: false, error: "not_found" };
  const { data: m, error } = await db.from("meetings").select("id, org_id, started_by, google_export_status, google_export_at").eq("id", meetingId).maybeSingle();
  if (error) throw new Error(`google export retry: meeting: ${error.message}`);
  if (!m) return { ok: false, error: "not_found" };
  const meeting = m as { id: string; org_id: string; started_by: string | null; google_export_status: string | null; google_export_at: string | null };
  const [{ data: org, error: e1 }, { data: member, error: e2 }] = await Promise.all([
    db.from("orgs").select("id, kind").eq("id", meeting.org_id).maybeSingle(),
    db.from("org_members").select("role").eq("org_id", meeting.org_id).eq("user_id", userId).maybeSingle(),
  ]);
  if (e1 || e2) throw new Error(`google export retry: ${(e1 ?? e2)!.message}`);
  const role = (member?.role as string | undefined) ?? null;
  if (!org || !canEditDocument({ role, orgKind: org.kind as string, isStarter: meeting.started_by === userId })) return { ok: false, error: "not_found" };
  if (exportState(meeting) !== "failed") return { ok: false, error: "not_failed" };
  await exportMeetingToGoogle(meetingId, deps);
  const { data: after, error: e3 } = await deps.admin().from("meetings").select("google_export_status, google_export_doc_id").eq("id", meetingId).maybeSingle();
  if (e3) throw new Error(`google export retry: read: ${e3.message}`);
  const a = (after ?? {}) as { google_export_status?: string | null; google_export_doc_id?: string | null };
  const status = a.google_export_status === "done" ? "done" : a.google_export_status === "pending" ? "pending" : "failed";
  return { ok: true, status, docId: status === "done" ? (a.google_export_doc_id ?? null) : null };
}
