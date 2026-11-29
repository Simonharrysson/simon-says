import "server-only";
import { after } from "next/server";
import { recordDocShares } from "@/lib/docs/access";
import { revokeLegacyShare, revokePermission, shareWith } from "@/lib/docs/create";
import { getGoogleAuth, GoogleAuthLostError } from "@/lib/google/client";
import { DriveAccountLostError, orgDriveClient } from "@/lib/google/drive-account";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { holdCrossingTasks } from "./summary";
import { hasTree } from "./tree";

// After the tree, a role or the membership of a Företag changed (0050): whoever can no longer see a
// meeting loses the Doc access Simon Says gave them, and tasks whose owner can no longer see their
// meeting are held for approval again. Idempotent and best effort: every failure is logged (ids
// only) and the next change runs it again. Shares are taken away through the starter's own grant,
// the only one that may change a Doc Simon Says created. Only the permission Simon Says created is
// removed (its id, 0053), never a share the starter added by hand; a share to an address the
// account no longer has (e-mail changed) is removed too, and made again to the new address if
// they still see the meeting.

/** How far back tasks are re-checked when people move. */
const HANDOFF_WINDOW_DAYS = 90;

export interface ReconcileResult {
  revoked: number;
  failed: number;
  checkedMeetings: number;
  /** Shares that could not be removed (the Doc owner's grant unavailable), queued and flagged. */
  blocked: number;
}

export async function reconcileForetag(orgId: string): Promise<ReconcileResult> {
  const db = supabaseAdmin();
  const result: ReconcileResult = { revoked: 0, failed: 0, checkedMeetings: 0, blocked: 0 };
  const { data: org, error: oe } = await db.from("orgs").select("*").eq("id", orgId).maybeSingle();
  if (oe) throw new Error(`reconcile: org: ${oe.message}`);
  if (!hasTree(org as { kind?: string; groups_enabled?: boolean } | null)) {
    // An org with the tree off (0054; any kind, 0072): every non-private meeting is everyone's, so a
    // task waiting for approval there is withdrawn (create_task_handoffs withdraws exactly those whose
    // owner can see the meeting now); one from a Privat möte keeps waiting. Approved ones stay.
    if ((org as { kind?: string } | null)?.kind !== "privat") {
      const { data: held, error } = await db.from("task_handoffs").select("meeting_id").eq("org_id", orgId).eq("status", "pending");
      if (error) console.error(`reconcile ${orgId}: pending handoffs: ${error.message}`);
      for (const id of new Set(((held ?? []) as { meeting_id: string }[]).map((h) => h.meeting_id))) {
        const { error: e2 } = await db.rpc("create_task_handoffs", { p_meeting_id: id, p_owners: [] });
        if (e2) console.error(`reconcile ${orgId}: withdraw handoffs: ${e2.message}`);
      }
    }
    // A Privat möte still narrows who sees it (0072): its Doc shares are checked below like any.
  }

  // `*`: drive_account_sub (0070) when the database has it.
  const { data: meetings, error: me } = await db.from("meetings").select("*").eq("org_id", orgId);
  if (me) throw new Error(`reconcile: meetings: ${me.message}`);
  const rows = (meetings ?? []) as { id: string; doc_id: string | null; started_by: string | null; status: string; started_at: string; drive_account_sub?: string | null }[];
  const ids = rows.map((m) => m.id);
  const { data: shares, error: se } = ids.length
    ? await db.from("meeting_doc_shares").select("meeting_id, user_id, email, permission_id, preexisting").in("meeting_id", ids)
    : { data: [], error: null };
  if (se) throw new Error(`reconcile: shares: ${se.message}`);

  const byMeeting = new Map<string, ShareRow[]>();
  for (const s of (shares ?? []) as ShareRow[]) byMeeting.set(s.meeting_id, [...(byMeeting.get(s.meeting_id) ?? []), s]);

  const emails = new Map<string, string | null>();
  const emailOf = async (userId: string) => {
    if (!emails.has(userId)) {
      const { data } = await db.auth.admin.getUserById(userId);
      emails.set(userId, data.user?.email ?? null);
    }
    return emails.get(userId) ?? null;
  };

  for (const m of rows) {
    const shared = byMeeting.get(m.id);
    if (!shared?.length || !m.doc_id || !m.started_by) continue;
    result.checkedMeetings++;
    const { data: viewers, error: ve } = await db.rpc("foretag_viewer_ids", { p_meeting_id: m.id });
    if (ve) {
      console.error(`reconcile ${m.id}: viewers: ${ve.message}`);
      result.failed++;
      continue;
    }
    const can = new Set((viewers ?? []) as string[]);
    const work: { share: ShareRow; current: string | null; reshare: boolean }[] = [];
    for (const share of shared) {
      if (share.user_id === m.started_by) continue;
      const current = await emailOf(share.user_id);
      const moved = Boolean(share.email && current && share.email.toLowerCase() !== current.toLowerCase());
      if (!can.has(share.user_id)) work.push({ share, current, reshare: false });
      else if (moved) work.push({ share, current, reshare: true });
    }
    if (!work.length) continue;
    let auth;
    try {
      // The grant that owns the Doc: the förening's Drive account that made it (0070), else the starter's.
      auth = m.drive_account_sub ? await orgDriveClient(orgId, m.drive_account_sub) : await getGoogleAuth(m.started_by);
    } catch (err) {
      console.error(`reconcile ${m.id}: the Doc owner's Google grant unavailable${err instanceof GoogleAuthLostError ? " (lost)" : ""}`);
      // Access that must go is never dropped silently: queued by permission id, flagged for the
      // admins ("could not be removed yet"), retried by the cron once the grant works again.
      result.blocked += await queueBlockedRevocations(db, orgId, m, work.filter((w) => !w.reshare).map((w) => w.share));
      result.failed += work.length;
      continue;
    }
    for (const { share, current, reshare } of work) {
      try {
        await revokeShare(auth, m.doc_id, m.id, share);
        const { error } = await db.from("meeting_doc_shares").delete().eq("meeting_id", m.id).eq("user_id", share.user_id);
        if (error) throw new Error(error.message);
        result.revoked++;
        if (reshare && current) {
          const grant = await shareWith(auth, m.doc_id, current, { checkExisting: true });
          await recordDocShares(m.id, [share.user_id], { [share.user_id]: { ...grant, email: current } });
        }
      } catch (err) {
        console.error(`reconcile ${m.id}: unshare failed: ${(err as Error).message}`);
        result.failed++;
      }
    }
  }

  // Tasks of recent meetings whose owner can no longer see them wait for approval again.
  const since = Date.now() - HANDOFF_WINDOW_DAYS * 86_400_000;
  for (const m of rows) if (m.status === "done" && Date.parse(m.started_at) >= since) await holdCrossingTasks(m.id);
  console.info(`reconcile ${orgId}: revoked ${result.revoked}, failed ${result.failed}, meetings ${result.checkedMeetings}`);
  return result;
}

/**
 * Shares Simon Says made that must go but can't now (the Doc owner's grant lapsed or the förening's
 * account is lost): one doc_share_revocations row each (by permission id, 0053/0070), blocked_at
 * set so admins see them, and the share row removed so the next pass doesn't queue it twice (the
 * revocation row owns it from here). A share without a permission id (before 0053) or one the
 * address had before stays as it was. Returns how many were queued.
 */
async function queueBlockedRevocations(
  db: ReturnType<typeof supabaseAdmin>,
  orgId: string,
  m: { id: string; doc_id: string | null; started_by: string | null; drive_account_sub?: string | null },
  shares: ShareRow[],
): Promise<number> {
  const due = shares.filter((s) => s.permission_id && !s.preexisting);
  if (!due.length || !m.doc_id) return 0;
  const now = new Date().toISOString();
  const rows = due.map((s) => ({
    doc_id: m.doc_id,
    owner_user_id: m.drive_account_sub ? null : m.started_by,
    permission_id: s.permission_id,
    org_id: orgId,
    drive_account_sub: m.drive_account_sub ?? null,
    blocked_at: now,
    // Whose share and which meeting (0078): the cron re-checks them before it revokes.
    meeting_id: m.id,
    user_id: s.user_id,
  }));
  let { error } = await db.from("doc_share_revocations").insert(rows);
  if (error && (error.code === "42703" || error.code === "PGRST204")) {
    // A database without 0078: queued as before (the run-time re-check then has nothing to go on).
    ({ error } = await db.from("doc_share_revocations").insert(rows.map((r) => ({ ...r, meeting_id: undefined, user_id: undefined }))));
  }
  if (error) {
    // Not queued: the share rows stay, so the next pass tries again.
    console.error(`reconcile ${m.id}: queue blocked revocations: ${error.message}`);
    return 0;
  }
  const { error: de } = await db.from("meeting_doc_shares").delete().eq("meeting_id", m.id).in("user_id", due.map((s) => s.user_id));
  if (de) console.error(`reconcile ${m.id}: drop queued shares: ${de.message}`);
  return due.length;
}

interface ShareRow {
  meeting_id: string;
  user_id: string;
  /** 0053; null on older rows. */
  email: string | null;
  permission_id: string | null;
  preexisting: boolean | null;
}

/**
 * Takes away the access Simon Says gave: exactly its permission (0053). An address that had access
 * before we shared keeps it. A row from before 0053 (no id; a new Doc of ours, shared by us with
 * that address) removes the non-owner permission of the address it went to, never another.
 */
async function revokeShare(auth: Awaited<ReturnType<typeof getGoogleAuth>>, docId: string, meetingId: string, share: ShareRow): Promise<void> {
  if (share.preexisting) return;
  if (share.permission_id) return revokePermission(auth, docId, share.permission_id);
  // Before 0053: the address the share went to (0053 filled it in), never the account's later one.
  if (share.email) await revokeLegacyShare(auth, docId, share.email);
  else console.warn(`reconcile ${meetingId}: an old share without its address; Drive left alone`);
}

/** How many queued companies and revocations one cron run takes. */
const DRAIN_LIMIT = 20;
/** How long a cron run holds a queued company (longer than the cron's 300 s run). */
const LEASE_MS = 10 * 60_000;
/** A revocation that keeps failing is flagged for the admins (blocked_at) after this many tries. */
const MAX_ATTEMPTS = 5;

/**
 * The 5-minute cron (0053): companies queued by changes made outside the app's actions (a person
 * relinked, an e-mail changed, an account deleted) are reconciled, and a deleted account's Drive
 * permissions are removed by id. Best effort; returns what it did.
 */
export async function drainForetagQueues(): Promise<{ orgs: number; revocations: number; kept: number }> {
  const db = supabaseAdmin();
  const done = { orgs: 0, revocations: 0, kept: 0 };
  const free = `leased_until.is.null,leased_until.lt.${new Date().toISOString()}`;
  const { data: queued, error: qe } = await db.from("foretag_reconcile_queue").select("org_id, queued_at").or(free).order("queued_at").limit(DRAIN_LIMIT);
  if (qe) console.error(`reconcile queue: ${qe.message}`);
  for (const { org_id, queued_at } of (queued ?? []) as { org_id: string; queued_at: string }[]) {
    // Leased, not removed: a run that dies (a timeout) leaves it for the next cron once the lease
    // ends. Removed only after it succeeded, and only if no change queued it again meanwhile.
    const { data: claimed } = await db
      .from("foretag_reconcile_queue")
      .update({ leased_until: new Date(Date.now() + LEASE_MS).toISOString() })
      .eq("org_id", org_id)
      .eq("queued_at", queued_at)
      .or(free)
      .select("org_id");
    if (!claimed?.length) continue;
    try {
      await reconcileForetag(org_id);
      await db.from("foretag_reconcile_queue").delete().eq("org_id", org_id).eq("queued_at", queued_at);
      done.orgs++;
    } catch (err) {
      // The lease runs out and the next cron tries again.
      console.error(`reconcile ${org_id}: ${(err as Error).message}`);
    }
  }

  for (const r of await revocationBatch(db)) {
    // Re-checked right before Google (security re-review of #81): the person may have rejoined and
    // be entitled again since this was queued. Their access is then theirs to keep, never revoked.
    const entitled = await stillEntitled(db, r);
    if (entitled === "unknown") continue; // checked again on the next run; never revoked blind
    if (entitled) {
      done.kept++;
      continue;
    }
    try {
      const owner = r.org_id && r.drive_account_sub ? await orgDriveClient(r.org_id, r.drive_account_sub) : await getGoogleAuth(r.owner_user_id!);
      await revokePermission(owner, r.doc_id, r.permission_id);
      await db.from("doc_share_revocations").delete().eq("id", r.id);
      done.revocations++;
    } catch (err) {
      if (err instanceof DriveAccountLostError) {
        // The förening's account (0070) is lost or disconnected: the share stays queued (never
        // dropped) and admins see it; a renew or reconnect of that account lets a later run remove it.
        if (!r.blocked_at) await db.from("doc_share_revocations").update({ blocked_at: new Date().toISOString() }).eq("id", r.id);
        console.warn(`revocation ${r.id}: the förening's Drive account is unavailable; kept`);
        continue;
      }
      const lost = err instanceof GoogleAuthLostError;
      console.error(`revocation ${r.id}: ${lost ? "starter's Google grant lost" : (err as Error).message}`);
      if (lost) {
        // The Doc owner's grant lapsed: kept and flagged (never dropped), so admins see it and a
        // later run removes it once the owner signs in again.
        if (!r.blocked_at) await db.from("doc_share_revocations").update({ blocked_at: new Date().toISOString() }).eq("id", r.id);
        continue;
      }
      if (r.attempts + 1 >= MAX_ATTEMPTS && !r.blocked_at) {
        // Failing for another reason (Google refusing, a bad id): never dropped. Kept and flagged like
        // a blocked one, so the admins see access that could not be removed; later runs still retry.
        await db
          .from("doc_share_revocations")
          .update({ attempts: r.attempts + 1, blocked_at: new Date().toISOString(), ...(r.org_id ? {} : { org_id: await orgOfDoc(db, r.doc_id) }) })
          .eq("id", r.id);
        console.warn(`revocation ${r.id}: failed ${MAX_ATTEMPTS} times; kept and flagged for the admins`);
      } else await db.from("doc_share_revocations").update({ attempts: r.attempts + 1 }).eq("id", r.id);
    }
  }
  return done;
}

interface RevocationRow {
  id: string;
  doc_id: string;
  owner_user_id: string | null;
  permission_id: string;
  attempts: number;
  org_id?: string | null;
  drive_account_sub?: string | null;
  blocked_at?: string | null;
  /** 0078: whose share it was, and of which meeting (null on older rows and account deletions). */
  meeting_id?: string | null;
  user_id?: string | null;
}

type Db = ReturnType<typeof supabaseAdmin>;

/**
 * May the person this revocation was queued for see the meeting again (rejoined, or back in the
 * group)? Then the access stays: the queue row goes and their share row is restored as ours (by
 * this permission id, so their next leave removes it again). Unless their access since is tracked
 * by another permission id: then this old one is revoked as queued. Without a person (older rows, account
 * deletions) a share recorded since with the same permission id on that Doc means the same: the
 * access was given again on purpose. "unknown": the check failed; nothing is revoked this run.
 */
async function stillEntitled(db: Db, r: RevocationRow): Promise<boolean | "unknown"> {
  if (r.meeting_id && r.user_id) {
    const { data: viewers, error } = await db.rpc("foretag_viewer_ids", { p_meeting_id: r.meeting_id });
    if (error) {
      console.error(`revocation ${r.id}: viewers: ${error.message}`);
      return "unknown";
    }
    if (!((viewers ?? []) as string[]).includes(r.user_id)) return false;
    const { data: rows, error: re } = await db.from("meeting_doc_shares").select("permission_id").eq("meeting_id", r.meeting_id).eq("user_id", r.user_id);
    if (re) {
      console.error(`revocation ${r.id}: share: ${re.message}`);
      return "unknown";
    }
    const current = ((rows ?? []) as { permission_id: string | null }[])[0];
    // Their access since is tracked by another permission (e.g. a new address): this old one goes.
    if (current?.permission_id && current.permission_id !== r.permission_id) return false;
    if (!current?.permission_id) {
      // No row, or one without an id (a re-share that found this very permission still there, so
      // it was recorded as theirs from before): it is ours, by this id, so their next leave removes it.
      const { data: u } = await db.auth.admin.getUserById(r.user_id);
      const { error: se } = await db
        .from("meeting_doc_shares")
        .upsert(
          { meeting_id: r.meeting_id, user_id: r.user_id, permission_id: r.permission_id, preexisting: false, ...(u.user?.email ? { email: u.user.email.toLowerCase() } : {}) },
          { onConflict: "meeting_id,user_id" },
        );
      if (se) {
        console.error(`revocation ${r.id}: restore share: ${se.message}`);
        return "unknown";
      }
      // They may have left between the check above and the write: their leave saw no share row,
      // so nothing was queued for it. Check again now that the row exists; if they are gone, undo
      // the row and let this revoke go ahead.
      const { data: after, error: ae2 } = await db.rpc("foretag_viewer_ids", { p_meeting_id: r.meeting_id });
      if (ae2) {
        console.error(`revocation ${r.id}: viewers (after restore): ${ae2.message}`);
        return "unknown";
      }
      if (!((after ?? []) as string[]).includes(r.user_id)) {
        await db.from("meeting_doc_shares").delete().eq("meeting_id", r.meeting_id).eq("user_id", r.user_id).eq("permission_id", r.permission_id);
        return false;
      }
    }
    await db.from("doc_share_revocations").delete().eq("id", r.id);
    console.info(`revocation ${r.id}: they may see the meeting again; access kept`);
    return true;
  }
  const { data: meetings, error: me } = await db.from("meetings").select("id").eq("doc_id", r.doc_id);
  if (me) {
    console.error(`revocation ${r.id}: meetings: ${me.message}`);
    return "unknown";
  }
  const ids = ((meetings ?? []) as { id: string }[]).map((m) => m.id);
  if (!ids.length) return false;
  const { data: again, error: ae } = await db.from("meeting_doc_shares").select("user_id").in("meeting_id", ids).eq("permission_id", r.permission_id).limit(1);
  if (ae) {
    console.error(`revocation ${r.id}: shares: ${ae.message}`);
    return "unknown";
  }
  if (!again?.length) return false;
  await db.from("doc_share_revocations").delete().eq("id", r.id);
  console.info(`revocation ${r.id}: shared again since; access kept`);
  return true;
}

/** The förening a Doc belongs to (a flagged row the admins' counts can find); null if unknown. */
async function orgOfDoc(db: Db, docId: string): Promise<string | null> {
  const { data } = await db.from("meetings").select("org_id").eq("doc_id", docId).limit(1);
  return ((data ?? []) as { org_id: string }[])[0]?.org_id ?? null;
}

/**
 * The next revocations: ready ones first, then a few waiting on a lost förening account (0070) so
 * those never crowd out the rest. A database without 0070: the queue as before.
 */
async function revocationBatch(db: ReturnType<typeof supabaseAdmin>): Promise<RevocationRow[]> {
  const ready = await db.from("doc_share_revocations").select("*").is("blocked_at", null).order("queued_at").limit(DRAIN_LIMIT);
  if (ready.error && (ready.error.code === "42703" || ready.error.code === "PGRST204")) {
    const all = await db.from("doc_share_revocations").select("*").order("queued_at").limit(DRAIN_LIMIT);
    if (all.error) console.error(`revocation queue: ${all.error.message}`);
    return (all.data ?? []) as RevocationRow[];
  }
  if (ready.error) console.error(`revocation queue: ${ready.error.message}`);
  const blocked = await db.from("doc_share_revocations").select("*").not("blocked_at", "is", null).order("queued_at").limit(BLOCKED_RETRIES);
  if (blocked.error) console.error(`revocation queue (waiting): ${blocked.error.message}`);
  return [...((ready.data ?? []) as RevocationRow[]), ...((blocked.data ?? []) as RevocationRow[])];
}

/** Waiting revocations retried per run (no Google call while the account stays lost). */
const BLOCKED_RETRIES = 20;

/**
 * Admins (0070): shares of a deleted account on the förening's Docs that could not be removed yet,
 * because the förening's Drive account is lost or disconnected. Service role; 0 on a database
 * without 0070.
 */
export async function blockedRevocationCount(orgId: string): Promise<number> {
  const { count, error } = await supabaseAdmin()
    .from("doc_share_revocations")
    .select("id", { count: "exact", head: true })
    .eq("org_id", orgId)
    .not("drive_account_sub", "is", null)
    .not("blocked_at", "is", null);
  if (error) {
    if (error.code !== "42703" && error.code !== "PGRST204") console.error(`revocation queue: count: ${error.message}`);
    return 0;
  }
  return count ?? 0;
}

/**
 * Admins: Doc access Simon Says gave that could not be removed yet because the Doc owner's own
 * Google grant lapsed (queueBlockedRevocations), per owner: their address and how many. The owner
 * signing in again lets the cron remove them; until then anyone can remove the sharing in Drive.
 * Service role; [] on a failure.
 */
export async function blockedOwnerShares(orgId: string): Promise<{ email: string; count: number }[]> {
  const db = supabaseAdmin();
  const { data, error } = await db
    .from("doc_share_revocations")
    .select("owner_user_id")
    .eq("org_id", orgId)
    .not("owner_user_id", "is", null)
    .not("blocked_at", "is", null)
    .limit(1000);
  if (error) {
    if (error.code !== "42703" && error.code !== "PGRST204") console.error(`revocation queue: owners: ${error.message}`);
    return [];
  }
  const counts = new Map<string, number>();
  for (const r of (data ?? []) as { owner_user_id: string }[]) counts.set(r.owner_user_id, (counts.get(r.owner_user_id) ?? 0) + 1);
  const out: { email: string; count: number }[] = [];
  for (const [id, count] of counts) {
    const { data: u } = await db.auth.admin.getUserById(id);
    if (u.user?.email) out.push({ email: u.user.email, count });
  }
  return out.sort((a, b) => b.count - a.count);
}

/** For server actions: run after the response, never failing the action. */
export function reconcileLater(orgId: string): Promise<void> {
  return reconcileForetag(orgId).then(
    () => undefined,
    (err: Error) => console.error(`reconcile ${orgId}: ${err.message}`),
  );
}

/** Schedules reconcileForetag after the response (a server action); outside a request it does nothing. */
export function reconcileAfter(orgId: string): void {
  try {
    after(() => reconcileLater(orgId));
  } catch {
    // Not in a request (a unit test calling the action): nothing to schedule.
  }
}
