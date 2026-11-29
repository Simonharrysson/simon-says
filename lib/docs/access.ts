import "server-only";
import type { OAuth2Client } from "google-auth-library";
import type { SupabaseClient } from "@supabase/supabase-js";
import { appCreatedDoc } from "@/lib/docs/access-state";
import { shareWith, type ShareGrant } from "@/lib/docs/create";
import { getGoogleAuth, GoogleAuthLostError } from "@/lib/google/client";
import { driveSubOf, orgDriveClient } from "@/lib/google/drive-account";
import { supabaseAdmin } from "@/lib/supabase/admin";

// Who can open a meeting's Doc (migration 0030, `meeting_doc_shares`). We don't ask Google per
// page view (one Drive call per meeting and member, and under drive.file a member's own token is
// not expected to see a Doc it neither created nor picked; not measured), so access is what Simon
// Says recorded: the starter owns or picked the Doc, every other member has a row once we shared
// it with them (at the start, when they joined, or when they asked on the org page).
// Shares always go through the STARTER's grant: the Doc's owner, the only one who may share a Doc
// we created (writersCanShare=false). The starter must still be a member of the förening. Simon
// Says only ever shares Docs it created (`appCreatedDoc`): an agenda Doc the förening wrote is
// theirs to share, so a member is told to ask the starter (no Drive call).
// A Doc the förening's Drive account made (0070, meetings.drive_account_sub) is shared through THAT
// account instead (it owns the Doc; the starter does not), and only while it is still connected.
// Logs carry ids only, never emails or Doc names.

export { appCreatedDoc };

/** A table this database doesn't have yet (code deployed before 0030). */
const missingTable = (code: string | undefined) => code === "42P01" || code === "PGRST205";

/** How one member's share was made (0053): the address, our permission or that they already had access. */
export type ShareDetail = ShareGrant & { email: string };

/**
 * Records that the meeting's Doc was shared with these members, with the Drive permission Simon
 * Says created for each when known (`details`), so revoking removes only that (0053). Best effort:
 * logged, never thrown.
 */
export async function recordDocShares(meetingId: string, userIds: string[], details: Record<string, ShareDetail> = {}): Promise<void> {
  if (!userIds.length) return;
  const rows = userIds.map((user_id) => {
    const d = details[user_id];
    return d
      ? { meeting_id: meetingId, user_id, email: d.email.toLowerCase(), permission_id: d.permissionId, preexisting: d.preexisting }
      : { meeting_id: meetingId, user_id };
  });
  const { error } = await supabaseAdmin().from("meeting_doc_shares").upsert(rows, { onConflict: "meeting_id,user_id", ignoreDuplicates: true });
  if (error) {
    if (missingTable(error.code)) console.warn("meeting_doc_shares missing (0030 not applied); share not recorded");
    else console.error(`meetings ${meetingId}: record doc shares: ${error.message}`);
  }
}

/**
 * The meetings whose Doc was shared with the signed-in user (RLS: own rows only, so no id filter:
 * a long `in (…)` list could fail and turn every row into "Få åtkomst"). A database without 0030
 * gives an empty set (everyone then sees "Få åtkomst").
 */
export async function sharedMeetingIds(db: SupabaseClient): Promise<Set<string>> {
  const { data, error } = await db.from("meeting_doc_shares").select("meeting_id");
  if (error) {
    if (!missingTable(error.code)) console.error(`meeting_doc_shares: read: ${error.message}`);
    return new Set();
  }
  return new Set(((data ?? []) as { meeting_id: string }[]).map((r) => r.meeting_id));
}

interface ShareableMeeting {
  id: string;
  org_id: string;
  /** 0030; null on older rows. */
  app_created_doc?: boolean | null;
  doc_id: string;
  started_by: string | null;
  agenda_doc: boolean;
  /** 0070: the förening's Drive account that made the Doc; absent: read it (driveSubOf). */
  drive_account_sub?: string | null;
}

export type ShareOutcome =
  /** Shared now (or it already was). */
  | "shared"
  /** Not a Doc Simon Says created (the förening's own agenda Doc): never shared by us. */
  | "not_ours"
  /** The starter is gone (left the förening, account deleted) or never recorded. */
  | "no_starter"
  /** The starter's Google connection has lapsed (or the förening's Drive account, for its Docs). */
  | "starter_google_lost"
  /** Google refused (e.g. not a Google account) or was unreachable. */
  | "failed";

/** One share through the starter's grant, recorded on success. */
async function shareOne(auth: OAuth2Client, meeting: ShareableMeeting, user: { id: string; email: string }): Promise<ShareOutcome> {
  let grant: ShareGrant;
  try {
    // A Doc that may already be shared: an address with access already is not ours to revoke later.
    grant = await shareWith(auth, meeting.doc_id, user.email, { checkExisting: true });
  } catch (err) {
    if (err instanceof GoogleAuthLostError) return "starter_google_lost";
    console.error(`meetings ${meeting.id}: share with member ${user.id} failed: ${(err as Error).message}`);
    return "failed";
  }
  await recordDocShares(meeting.id, [user.id], { [user.id]: { ...grant, email: user.email } });
  return "shared";
}

/** The ones of `userIds` that are still members of the förening (service role). */
async function stillMembers(orgId: string, userIds: string[]): Promise<Set<string>> {
  if (!userIds.length) return new Set();
  const { data, error } = await supabaseAdmin().from("org_members").select("user_id").eq("org_id", orgId).in("user_id", userIds);
  if (error) throw new Error(`doc shares: members: ${error.message}`);
  return new Set(((data ?? []) as { user_id: string }[]).map((r) => r.user_id));
}

/**
 * Share one meeting's Doc with a member who asked (the org page): only a Doc Simon Says created.
 * The caller has checked, as the user, that they are a member of the meeting's förening.
 * `user.email` is their sign-in address. A starter who has left the förening is never used.
 */
export async function shareMeetingDocWith(meeting: ShareableMeeting, user: { id: string; email: string }): Promise<ShareOutcome> {
  if (!meeting.started_by) return "no_starter";
  if (meeting.started_by === user.id) return "shared";
  if (!appCreatedDoc(meeting)) return "not_ours";
  const orgSub = meeting.drive_account_sub !== undefined ? meeting.drive_account_sub : await driveSubOf("meetings", meeting.id);
  // The förening's account owns its Docs (0070): shared through it, whether or not the starter stayed.
  if (!orgSub && !(await stillMembers(meeting.org_id, [meeting.started_by])).has(meeting.started_by)) return "no_starter";
  let auth: OAuth2Client;
  try {
    auth = orgSub ? await orgDriveClient(meeting.org_id, orgSub) : await getGoogleAuth(meeting.started_by);
  } catch (err) {
    if (err instanceof GoogleAuthLostError) return "starter_google_lost";
    console.error(`meetings ${meeting.id}: starter auth: ${(err as Error).message}`);
    return "failed";
  }
  return shareOne(auth, meeting, user);
}

/**
 * The most meetings shared on one join: the newest the member may see (counted after the
 * visibility filter, so other groups' or Privat meetings never use up the room). Older ones can be
 * asked for on the org page.
 */
export const JOIN_SHARE_LIMIT = 60;
/** How many recent meetings one join looks through before the visibility filter. */
const JOIN_SCAN_LIMIT = 500;

/**
 * A member just joined: share the förening's earlier meeting Docs with them, through each
 * starter's own grant (starters still in the förening; only Docs Simon Says created; ones already
 * shared skipped). Runs after the join response (`after`), best effort: returns how
 * many were shared.
 */
export async function shareOrgDocsWithNewMember(orgId: string, user: { id: string; email: string }): Promise<number> {
  const db = supabaseAdmin();
  const query = (columns: string) =>
    db
      .from("meetings")
      .select(columns)
      .eq("org_id", orgId)
      .not("started_by", "is", null)
      .neq("started_by", user.id)
      // Never an abandoned meeting or a Testmöte.
      .neq("status", "abandoned")
      .eq("is_test", false)
      .order("started_at", { ascending: false })
      .limit(JOIN_SCAN_LIMIT);
  const BASE = "id, org_id, doc_id, started_by, agenda_doc, app_created_doc";
  let { data, error } = await query(`${BASE}, drive_account_sub`);
  // A database without 0070: no Doc of a förening account exists.
  if (error && (error.code === "42703" || error.code === "PGRST204")) ({ data, error } = await query(BASE));
  if (error) {
    console.error(`join share: meetings: ${error.message}`);
    return 0;
  }
  // Only meetings the new member can see (0050/0054: the tree, a Privat möte), by the database's
  // own rule; a failed check shares nothing.
  const rows = ((data ?? []) as unknown as ShareableMeeting[]).map((m) => ({ ...m, drive_account_sub: m.drive_account_sub ?? null }));
  const { data: visible, error: ve } = rows.length
    ? await db.rpc("visible_meeting_ids", { p_user: user.id, p_ids: rows.map((m) => m.id) })
    : { data: [], error: null };
  if (ve) {
    console.error(`join share: visibility: ${ve.message}`);
    return 0;
  }
  const canSee = new Set((visible ?? []) as string[]);
  // The newest JOIN_SHARE_LIMIT the member may see (rows are newest first).
  const all = rows.filter((m) => canSee.has(m.id) && m.doc_id && appCreatedDoc(m)).slice(0, JOIN_SHARE_LIMIT);
  // Only starters still in the förening: someone who left keeps their Drive, not our use of it.
  // A Doc of the förening's Drive account (0070) is shared through that account instead.
  const members = await stillMembers(orgId, [...new Set(all.filter((m) => !m.drive_account_sub).map((m) => m.started_by!))]);
  const meetings = all.filter((m) => m.drive_account_sub || members.has(m.started_by!));
  const done = await sharedIdsFor(user.id, meetings.map((m) => m.id));

  // One grant per Doc owner: `org:<sub>` for the förening's account, else the starter's id.
  const byOwner = new Map<string, ShareableMeeting[]>();
  for (const m of meetings) {
    if (done.has(m.id)) continue;
    const key = m.drive_account_sub ? `org:${m.drive_account_sub}` : m.started_by!;
    byOwner.set(key, [...(byOwner.get(key) ?? []), m]);
  }
  let shared = 0;
  for (const [owner, list] of byOwner) {
    let auth: OAuth2Client;
    try {
      auth = owner.startsWith("org:") ? await orgDriveClient(orgId, owner.slice(4)) : await getGoogleAuth(owner);
    } catch (err) {
      // Their meetings stay "ask" on the org page.
      if (!(err instanceof GoogleAuthLostError)) console.error(`join share: owner auth: ${(err as Error).message}`);
      continue;
    }
    for (const m of list) {
      const outcome = await shareOne(auth, m, user);
      if (outcome === "shared") shared++;
      if (outcome === "starter_google_lost") break;
    }
  }
  return shared;
}

/** Service role: the meetings among `ids` already shared with `userId`. */
async function sharedIdsFor(userId: string, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const { data, error } = await supabaseAdmin().from("meeting_doc_shares").select("meeting_id").eq("user_id", userId).in("meeting_id", ids);
  if (error) {
    if (!missingTable(error.code)) console.error(`join share: shares: ${error.message}`);
    return new Set();
  }
  return new Set(((data ?? []) as { meeting_id: string }[]).map((r) => r.meeting_id));
}

/** "Få åtkomst" presses allowed per member and meeting per hour (each is a Drive call on the starter's quota). */
export const ACCESS_REQUESTS_PER_HOUR = 3;

/**
 * Counts one "Få åtkomst" press; false when this member already pressed it
 * ACCESS_REQUESTS_PER_HOUR times for this meeting in the last hour. Without 0030: true.
 */
export async function claimAccessRequest(meetingId: string, userId: string, now = new Date()): Promise<boolean> {
  const db = supabaseAdmin();
  const since = new Date(now.getTime() - 3_600_000).toISOString();
  const { count, error } = await db
    .from("doc_access_requests")
    .select("meeting_id", { count: "exact", head: true })
    .eq("meeting_id", meetingId)
    .eq("user_id", userId)
    .gte("at", since);
  if (error) {
    if (!missingTable(error.code)) console.error(`doc access: count: ${error.message}`);
    return true;
  }
  if ((count ?? 0) >= ACCESS_REQUESTS_PER_HOUR) return false;
  const { error: insertError } = await db.from("doc_access_requests").insert({ meeting_id: meetingId, user_id: userId });
  if (insertError) console.error(`doc access: claim: ${insertError.message}`);
  return true;
}

/**
 * Each meeting's `app_created_doc` (0030), as the user (RLS: their föreningar). A database
 * without 0030 gives an empty map (docAccessFor then reads `not agenda_doc`).
 */
export async function appCreatedFlags(db: SupabaseClient, orgId: string): Promise<Map<string, boolean | null>> {
  const { data, error } = await db.from("meetings").select("id, app_created_doc").eq("org_id", orgId);
  if (error) {
    if (error.code !== "42703" && error.code !== "PGRST204") console.error(`meetings: app_created_doc: ${error.message}`);
    return new Map();
  }
  return new Map(((data ?? []) as { id: string; app_created_doc: boolean | null }[]).map((r) => [r.id, r.app_created_doc]));
}
