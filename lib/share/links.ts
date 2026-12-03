import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isUuid } from "@/lib/db/ids";
import { canShareDocument, mayCreateShareLink } from "@/lib/document/rules";
import { appOrigin } from "@/lib/origin";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { openToken, sealToken } from "./seal";
import { hashShareToken, newShareToken, sharePath } from "./token";

// A meeting's read-only share link (0094), for the meeting page's "Dela": create (or copy the one
// there is), and "Sluta dela". Checked as the user, like a line edit (lib/document/edit.ts): their
// own client reads the meeting (RLS: a meeting they can't see, or one kept to an audience they're
// not in, isn't there), then canShareDocument decides (a member, never a guest; in Privat its
// owner). A private or group meeting is linked (made or copied) only by who started it or an org
// admin (mayCreateShareLink); anyone who may share may stop it. Anyone else gets not_found,
// exactly as for a meeting that doesn't exist. Written with the service role (server-only table).
// Revoking is by meeting, never by a link id from the client.

export interface ShareState {
  /** A working link exists (it may still be one this person can't see: `url` null). */
  shared: boolean;
  /** The link, for someone who may make or copy it and when it can be read back; else null. */
  url: string | null;
  /** May make or copy the link (else only stop it). */
  canCreate: boolean;
}

export type ShareResult = ({ ok: true } & ShareState) | { ok: false; error: "not_found" };

export interface ShareDeps {
  admin: () => SupabaseClient;
  origin: () => string;
  now?: () => Date;
}

export const defaultShareDeps: ShareDeps = { admin: supabaseAdmin, origin: () => appOrigin() };

interface Access {
  mayShare: boolean;
  canCreate: boolean;
}

/** What `userId` may do with this meeting's link. Reads as the user (`db` is their own client). */
export async function shareAccess(db: SupabaseClient, userId: string, meetingId: string): Promise<Access> {
  const none = { mayShare: false, canCreate: false };
  if (!isUuid(meetingId)) return none;
  const { data: m, error } = await db.from("meetings").select("id, org_id, started_by, private, group_id").eq("id", meetingId).maybeSingle();
  if (error) throw new Error(`share: meeting: ${error.message}`);
  if (!m) return none;
  const [org, member] = await Promise.all([
    db.from("orgs").select("kind").eq("id", m.org_id).maybeSingle(),
    db.from("org_members").select("role").eq("org_id", m.org_id).eq("user_id", userId).maybeSingle(),
  ]);
  if (org.error || member.error) throw new Error(`share: ${(org.error ?? member.error)!.message}`);
  if (!org.data) return none;
  const role = (member.data?.role as string | undefined) ?? null;
  const isStarter = m.started_by === userId;
  const mayShare = canShareDocument({ role, orgKind: org.data.kind as string, isStarter });
  const restricted = m.private === true || m.group_id != null;
  return { mayShare, canCreate: mayCreateShareLink({ mayShare, restricted, isStarter, isAdmin: role === "admin" }) };
}

/** May `userId` share (at least stop sharing) this meeting's protocol? */
export async function mayShareMeeting(db: SupabaseClient, userId: string, meetingId: string): Promise<boolean> {
  return (await shareAccess(db, userId, meetingId)).mayShare;
}

const urlOf = (deps: ShareDeps, token: string) => `${deps.origin()}${sharePath(token)}`;

type LiveRow = { id: string; token_enc: string | null; expires_at: string | null };

/** The meeting's unrevoked row (service role), expired or not, or null. */
async function liveRow(admin: SupabaseClient, meetingId: string): Promise<LiveRow | null> {
  const { data, error } = await admin.from("meeting_share_links").select("id, token_enc, expires_at").eq("meeting_id", meetingId).is("revoked_at", null).maybeSingle();
  if (error) throw new Error(`share: link: ${error.message}`);
  return (data as LiveRow | null) ?? null;
}

/** Past its end date: as good as revoked (the next create replaces it). */
const expired = (row: LiveRow, now: Date) => row.expires_at !== null && Date.parse(row.expires_at) <= now.getTime();

/** A row whose link still works (its token may still be unreadable to us). */
const working = (row: LiveRow | null, now: Date): row is LiveRow => row !== null && !expired(row, now);

const tokenOf = (row: LiveRow, meetingId: string) => (row.token_enc ? openToken(row.token_enc, meetingId) : null);

/**
 * The link there is now (for the page). A working link whose token can't be read back (a changed
 * key) is still `shared`, so the page offers "Sluta dela" and a new link, never "not shared".
 */
export async function shareLinkState(db: SupabaseClient, userId: string, meetingId: string, deps: ShareDeps = defaultShareDeps): Promise<ShareResult> {
  const access = await shareAccess(db, userId, meetingId);
  if (!access.mayShare) return { ok: false, error: "not_found" };
  const row = await liveRow(deps.admin(), meetingId);
  const live = working(row, deps.now?.() ?? new Date()) ? row : null;
  const token = live && access.canCreate ? tokenOf(live, meetingId) : null;
  return { ok: true, shared: live !== null, url: token ? urlOf(deps, token) : null, canCreate: access.canCreate };
}

/**
 * "Dela läsbar länk": the live link, made now when there is none. A live link that can't be read
 * back is replaced ("Ny länk": the old one stops working). Two presses at once get one link.
 */
export async function createShareLink(db: SupabaseClient, userId: string, meetingId: string, deps: ShareDeps = defaultShareDeps): Promise<ShareResult> {
  const access = await shareAccess(db, userId, meetingId);
  if (!access.canCreate) return { ok: false, error: "not_found" };
  const admin = deps.admin();
  const now = deps.now?.() ?? new Date();
  const row = await liveRow(admin, meetingId);
  const live = working(row, now) ? tokenOf(row, meetingId) : null;
  if (live) return { ok: true, shared: true, url: urlOf(deps, live), canCreate: true };
  // Only the row just read (expired or unreadable): never a link someone else made since.
  if (row) await retire(admin, meetingId, userId, now, row.id);
  const token = newShareToken();
  const { error } = await admin
    .from("meeting_share_links")
    .insert({ meeting_id: meetingId, token_hash: hashShareToken(token), token_enc: sealToken(token, meetingId), created_by: userId });
  if (error) {
    // Someone else made it in the meantime (one live link per meeting): theirs is the link.
    if (error.code === "23505") {
      const other = await liveRow(admin, meetingId);
      const theirs = working(other, now) ? tokenOf(other, meetingId) : null;
      if (theirs) return { ok: true, shared: true, url: urlOf(deps, theirs), canCreate: true };
    }
    throw new Error(`share: create: ${error.message}`);
  }
  return { ok: true, shared: true, url: urlOf(deps, token), canCreate: true };
}

/** Revoke the meeting's live link (`rowId`: only that row). */
async function retire(admin: SupabaseClient, meetingId: string, userId: string, now: Date, rowId?: string): Promise<void> {
  let q = admin
    .from("meeting_share_links")
    .update({ revoked_at: now.toISOString(), revoked_by: userId, token_enc: null })
    .eq("meeting_id", meetingId)
    .is("revoked_at", null);
  if (rowId) q = q.eq("id", rowId);
  const { error } = await q;
  if (error) throw new Error(`share: revoke: ${error.message}`);
}

/** "Sluta dela": the live link stops working at once (and its token is forgotten). */
export async function revokeShareLink(db: SupabaseClient, userId: string, meetingId: string, deps: ShareDeps = defaultShareDeps): Promise<ShareResult> {
  const access = await shareAccess(db, userId, meetingId);
  if (!access.mayShare) return { ok: false, error: "not_found" };
  await retire(deps.admin(), meetingId, userId, deps.now?.() ?? new Date());
  return { ok: true, shared: false, url: null, canCreate: access.canCreate };
}
