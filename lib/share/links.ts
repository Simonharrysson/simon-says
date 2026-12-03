import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decrypt, encrypt } from "@/lib/crypto";
import { isUuid } from "@/lib/db/ids";
import { canShareDocument } from "@/lib/document/rules";
import { appOrigin } from "@/lib/origin";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { hashShareToken, newShareToken, sharePath } from "./token";

// A meeting's read-only share link (0094), for the meeting page's "Dela": create (or copy the one
// there is), and "Sluta dela". Checked as the user, like a line edit (lib/document/edit.ts): their
// own client reads the meeting (RLS: a meeting they can't see, or one kept to an audience they're
// not in, isn't there), then canShareDocument decides (a member, never a guest; in Privat its
// owner). Anyone else gets not_found, exactly as for a meeting that doesn't exist. Written with the
// service role: the table is server-only. Revoking is by meeting, never by a link id from the client.

export type ShareResult = { ok: true; url: string | null } | { ok: false; error: "not_found" };

export interface ShareDeps {
  admin: () => SupabaseClient;
  origin: () => string;
  now?: () => Date;
}

export const defaultShareDeps: ShareDeps = { admin: supabaseAdmin, origin: () => appOrigin() };

/** May `userId` share this meeting's protocol? Reads as the user (`db` is their own client). */
export async function mayShareMeeting(db: SupabaseClient, userId: string, meetingId: string): Promise<boolean> {
  if (!isUuid(meetingId)) return false;
  const { data: m, error } = await db.from("meetings").select("id, org_id, started_by").eq("id", meetingId).maybeSingle();
  if (error) throw new Error(`share: meeting: ${error.message}`);
  if (!m) return false;
  const [org, member] = await Promise.all([
    db.from("orgs").select("kind").eq("id", m.org_id).maybeSingle(),
    db.from("org_members").select("role").eq("org_id", m.org_id).eq("user_id", userId).maybeSingle(),
  ]);
  if (org.error || member.error) throw new Error(`share: ${(org.error ?? member.error)!.message}`);
  if (!org.data) return false;
  return canShareDocument({ role: (member.data?.role as string | undefined) ?? null, orgKind: org.data.kind as string, isStarter: m.started_by === userId });
}

const urlOf = (deps: ShareDeps, token: string) => `${deps.origin()}${sharePath(token)}`;

/** The live link's token, or null when it can't be read back (a changed key): then it is replaced. */
function tokenOf(link: { token_enc: string | null } | null): string | null {
  if (!link?.token_enc) return null;
  try {
    return decrypt(link.token_enc);
  } catch {
    return null;
  }
}

/** The live link's row for a meeting (service role), or null. */
async function liveLink(admin: SupabaseClient, meetingId: string, now: Date): Promise<{ id: string; token_enc: string | null; expires_at: string | null } | null> {
  const { data, error } = await admin.from("meeting_share_links").select("id, token_enc, expires_at").eq("meeting_id", meetingId).is("revoked_at", null).maybeSingle();
  if (error) throw new Error(`share: link: ${error.message}`);
  if (!data) return null;
  // Past its end date: as good as revoked (the next create replaces it).
  if (data.expires_at && Date.parse(data.expires_at as string) <= now.getTime()) return null;
  return data as { id: string; token_enc: string | null; expires_at: string | null };
}

/** The link there is now (for the page): its URL, or null when the meeting isn't shared. */
export async function shareLinkState(db: SupabaseClient, userId: string, meetingId: string, deps: ShareDeps = defaultShareDeps): Promise<ShareResult> {
  if (!(await mayShareMeeting(db, userId, meetingId))) return { ok: false, error: "not_found" };
  const token = tokenOf(await liveLink(deps.admin(), meetingId, deps.now?.() ?? new Date()));
  return { ok: true, url: token ? urlOf(deps, token) : null };
}

/** "Dela läsbar länk": the live link, made now when there is none. Two presses at once get one link. */
export async function createShareLink(db: SupabaseClient, userId: string, meetingId: string, deps: ShareDeps = defaultShareDeps): Promise<ShareResult> {
  if (!(await mayShareMeeting(db, userId, meetingId))) return { ok: false, error: "not_found" };
  const admin = deps.admin();
  const now = deps.now?.() ?? new Date();
  const live = tokenOf(await liveLink(admin, meetingId, now));
  if (live) return { ok: true, url: urlOf(deps, live) };
  // An expired (or unreadable) live row is retired first, so the new one can be the live one.
  await retire(admin, meetingId, userId, now);
  const token = newShareToken();
  const { error } = await admin
    .from("meeting_share_links")
    .insert({ meeting_id: meetingId, token_hash: hashShareToken(token), token_enc: encrypt(token), created_by: userId });
  if (error) {
    // Someone else made it in the meantime (one live link per meeting): theirs is the link.
    if (error.code === "23505") {
      const other = tokenOf(await liveLink(admin, meetingId, now));
      if (other) return { ok: true, url: urlOf(deps, other) };
    }
    throw new Error(`share: create: ${error.message}`);
  }
  return { ok: true, url: urlOf(deps, token) };
}

async function retire(admin: SupabaseClient, meetingId: string, userId: string, now: Date): Promise<void> {
  const { error } = await admin
    .from("meeting_share_links")
    .update({ revoked_at: now.toISOString(), revoked_by: userId, token_enc: null })
    .eq("meeting_id", meetingId)
    .is("revoked_at", null);
  if (error) throw new Error(`share: revoke: ${error.message}`);
}

/** "Sluta dela": the live link stops working at once (and its token is forgotten). */
export async function revokeShareLink(db: SupabaseClient, userId: string, meetingId: string, deps: ShareDeps = defaultShareDeps): Promise<ShareResult> {
  if (!(await mayShareMeeting(db, userId, meetingId))) return { ok: false, error: "not_found" };
  await retire(deps.admin(), meetingId, userId, deps.now?.() ?? new Date());
  return { ok: true, url: null };
}
