import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { createOrg, joinOrg, leaveOrg, removeMember, setMemberRole } from "@/lib/db/orgs";

// 0077 (security review of PR #81): leaving, being removed or a role change queues the org for the
// cron's reconcile pass, which takes away the Doc access Simon Says gave to whoever can no longer
// see the meeting. When the Doc owner's grant has lapsed the revocation is never dropped: queued
// with blocked_at for the admins to see, and removed once the grant works again. Google is faked;
// the föreningar and people are fictional.

const g = vi.hoisted(() => ({ deleted: [] as { who: string; fileId: string; permissionId: string }[], lost: new Set<string>(), failing: new Set<string>() }));
vi.mock("@/lib/supabase/admin", async () => ({ supabaseAdmin: (await import("@/test/local-supabase")).adminClient }));
vi.mock("@/lib/google/client", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/google/client")>();
  return {
    ...real,
    getGoogleAuth: async (userId: string) => {
      if (g.lost.has(userId)) throw new real.GoogleAuthLostError(userId, "test");
      return { who: `user:${userId}` };
    },
  };
});
vi.mock("@/lib/google/docs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/google/docs")>()),
  driveApi: (auth: { who: string }) => ({
    permissions: {
      delete: async (a: { fileId: string; permissionId: string }) => {
        // Google refusing for a reason that is not the grant (follow-up (b)).
        if (g.failing.has(a.permissionId)) throw Object.assign(new Error("Google: 500"), { code: 500 });
        g.deleted.push({ who: auth.who, ...a });
        return {};
      },
    },
  }),
}));

const { blockedOwnerShares, blockedRevocationCount, drainForetagQueues, reconcileForetag } = await import("@/lib/foretag/reconcile");

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};
const queued = async (orgId: string) => (must("q", await adminClient().from("foretag_reconcile_queue").select("org_id").eq("org_id", orgId)) ?? []).length;

describe.skipIf(!hasLocalSupabase)("membership changes take Doc access away (0077)", () => {
  let admin: TestUser;
  let orgId: string;
  let invite: string;

  // Never leave a flagged revocation behind for another file's cron run to pick up.
  afterAll(async () => {
    if (!orgId) return;
    await adminClient().from("doc_share_revocations").delete().eq("org_id", orgId);
    await adminClient().from("foretag_reconcile_queue").delete().eq("org_id", orgId);
  });

  beforeAll(async () => {
    admin = await createTestUser("mr-adm");
    const r = await createOrg(admin.db, "Återkallelseföreningen");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
    invite = (must("org", await adminClient().from("orgs").select("invite_code").eq("id", orgId).single()) as { invite_code: string }).invite_code;
  });

  /** A meeting `starter` ran, its Doc shared by Simon Says with `member` (permission `perm`). */
  async function sharedDoc(starter: TestUser, member: TestUser, perm: string): Promise<{ meetingId: string; docId: string }> {
    const docId = `doc-${crypto.randomUUID()}`;
    const m = must("m", await adminClient().from("meetings").insert({ org_id: orgId, started_by: starter.id, doc_id: docId, notes_tab_id: "t.0", status: "done" }).select("id").single()) as { id: string };
    must("share", await adminClient().from("meeting_doc_shares").insert({ meeting_id: m.id, user_id: member.id, email: member.email, permission_id: perm, preexisting: false }));
    return { meetingId: m.id, docId };
  }
  const shareRows = async (meetingId: string) => must("s", await adminClient().from("meeting_doc_shares").select("user_id").eq("meeting_id", meetingId)) ?? [];

  it("a member removed by an admin is queued, and the cron revokes exactly the access Simon Says gave", async () => {
    const member = await createTestUser("mr-mem");
    expect(await joinOrg(member.db, invite)).toBe(orgId);
    const { meetingId, docId } = await sharedDoc(admin, member, "perm-removed");
    await adminClient().from("foretag_reconcile_queue").delete().eq("org_id", orgId);
    expect(await removeMember(admin.db, orgId, member.id)).toBe("removed");
    // Durable: queued by the trigger, whether or not the request's own pass ever runs.
    expect(await queued(orgId)).toBe(1);
    g.deleted = [];
    // What the cron runs for a queued org (the shared test database's queue may hold other
    // files' orgs ahead of this one, so the pass is run for this org directly).
    await reconcileForetag(orgId);
    expect(g.deleted).toContainEqual(expect.objectContaining({ who: `user:${admin.id}`, fileId: docId, permissionId: "perm-removed" }));
    expect(await shareRows(meetingId)).toEqual([]);
    await adminClient().from("foretag_reconcile_queue").delete().eq("org_id", orgId);
  });

  it("leaving and a role change queue the org too; a member who never got a Doc adds no work", async () => {
    const plain = await createTestUser("mr-plain");
    expect(await joinOrg(plain.db, invite)).toBe(orgId);
    await adminClient().from("foretag_reconcile_queue").delete().eq("org_id", orgId);
    expect(await leaveOrg(plain.db, orgId)).toBe("removed");
    expect(await queued(orgId)).toBe(0);

    const member = await createTestUser("mr-leave");
    expect(await joinOrg(member.db, invite)).toBe(orgId);
    await sharedDoc(admin, member, "perm-leave");
    await adminClient().from("foretag_reconcile_queue").delete().eq("org_id", orgId);
    expect(await setMemberRole(admin.db, orgId, member.id, "admin")).toBe("ok");
    expect(await queued(orgId)).toBe(1);
    await adminClient().from("foretag_reconcile_queue").delete().eq("org_id", orgId);
    expect(await leaveOrg(member.db, orgId)).toBe("removed");
    expect(await queued(orgId)).toBe(1);
    // The pass the cron runs takes their access away.
    g.deleted = [];
    await reconcileForetag(orgId);
    expect(g.deleted).toContainEqual(expect.objectContaining({ permissionId: "perm-leave" }));
    await adminClient().from("foretag_reconcile_queue").delete().eq("org_id", orgId);
  });

  it("the Doc owner's grant lapsed: recorded with blocked_at, shown to admins, never dropped; revoked once it works again", async () => {
    const starter = await createTestUser("mr-starter");
    const member = await createTestUser("mr-gone");
    expect(await joinOrg(starter.db, invite)).toBe(orgId);
    expect(await joinOrg(member.db, invite)).toBe(orgId);
    const { meetingId, docId } = await sharedDoc(starter, member, "perm-blocked");
    expect(await removeMember(admin.db, orgId, member.id)).toBe("removed");
    g.lost.add(starter.id);
    g.deleted = [];
    const r = await reconcileForetag(orgId);
    expect(r.blocked).toBe(1);
    expect(g.deleted).toEqual([]);
    const rows = must("rev", await adminClient().from("doc_share_revocations").select("owner_user_id, permission_id, org_id, blocked_at").eq("doc_id", docId)) ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ owner_user_id: starter.id, permission_id: "perm-blocked", org_id: orgId });
    expect(rows[0].blocked_at).not.toBeNull();
    // The revocation row owns it now: the next pass doesn't queue it twice.
    expect(await shareRows(meetingId)).toEqual([]);
    expect((await reconcileForetag(orgId)).blocked).toBe(0);
    // Admins see whose grant it waits on; the förening account's own count is unaffected.
    expect(await blockedOwnerShares(orgId)).toEqual([{ email: starter.email, count: 1 }]);
    expect(await blockedRevocationCount(orgId)).toBe(0);

    // Still lapsed: the cron keeps it (never dropped).
    await drainForetagQueues();
    expect(must("rev", await adminClient().from("doc_share_revocations").select("id").eq("doc_id", docId))).toHaveLength(1);
    expect(g.deleted).toEqual([]);

    // The starter signs in again: removed through their grant, and the notice goes.
    g.lost.delete(starter.id);
    await drainForetagQueues();
    expect(g.deleted).toContainEqual(expect.objectContaining({ who: `user:${starter.id}`, fileId: docId, permissionId: "perm-blocked" }));
    expect(must("rev", await adminClient().from("doc_share_revocations").select("id").eq("doc_id", docId))).toHaveLength(0);
    expect(await blockedOwnerShares(orgId)).toEqual([]);
  });

  it("rejoined before the queued revocation runs: membership and visibility are re-checked, the new access stays (0078)", async () => {
    const starter = await createTestUser("mr-rj-start");
    const member = await createTestUser("mr-rejoin");
    expect(await joinOrg(starter.db, invite)).toBe(orgId);
    expect(await joinOrg(member.db, invite)).toBe(orgId);
    const { meetingId, docId } = await sharedDoc(starter, member, "perm-rejoin");
    expect(await removeMember(admin.db, orgId, member.id)).toBe("removed");
    g.lost.add(starter.id);
    expect((await reconcileForetag(orgId)).blocked).toBe(1);
    const rows = must("rev", await adminClient().from("doc_share_revocations").select("meeting_id, user_id").eq("doc_id", docId)) ?? [];
    expect(rows).toEqual([{ meeting_id: meetingId, user_id: member.id }]);

    // They come back, and the join's share finds the old permission still there (preexisting, no id).
    expect(await joinOrg(member.db, invite)).toBe(orgId);
    must("reshare", await adminClient().from("meeting_doc_shares").insert({ meeting_id: meetingId, user_id: member.id, email: member.email, permission_id: null, preexisting: true }));
    g.lost.delete(starter.id);
    g.deleted = [];
    await drainForetagQueues();
    expect(g.deleted).not.toContainEqual(expect.objectContaining({ permissionId: "perm-rejoin" }));
    expect(must("rev", await adminClient().from("doc_share_revocations").select("id").eq("doc_id", docId))).toHaveLength(0);
    // Ours again, by its id: leaving a second time takes it away.
    expect(must("s", await adminClient().from("meeting_doc_shares").select("permission_id, preexisting").eq("meeting_id", meetingId).eq("user_id", member.id))).toEqual([
      { permission_id: "perm-rejoin", preexisting: false },
    ]);
    expect(await leaveOrg(member.db, orgId)).toBe("removed");
    await reconcileForetag(orgId);
    expect(g.deleted).toContainEqual(expect.objectContaining({ fileId: docId, permissionId: "perm-rejoin" }));
    await adminClient().from("foretag_reconcile_queue").delete().eq("org_id", orgId);
  });

  it("a revocation that fails five times for another reason is kept and flagged for the admins, never dropped (0078)", async () => {
    const docId = `doc-${crypto.randomUUID()}`;
    must("m", await adminClient().from("meetings").insert({ org_id: orgId, started_by: admin.id, doc_id: docId, notes_tab_id: "t.0", status: "done" }));
    // Queued without its förening (as the account-deletion trigger queues it), one try left.
    must("q", await adminClient().from("doc_share_revocations").insert({ doc_id: docId, owner_user_id: admin.id, permission_id: "perm-fail", attempts: 4 }));
    g.failing.add("perm-fail");
    await drainForetagQueues();
    const rows = must("rev", await adminClient().from("doc_share_revocations").select("attempts, blocked_at, org_id").eq("doc_id", docId)) ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ attempts: 5, org_id: orgId });
    expect(rows[0].blocked_at).not.toBeNull();
    expect(await blockedOwnerShares(orgId)).toContainEqual({ email: admin.email, count: 1 });
    // Google answers again: removed, and the notice goes.
    g.failing.delete("perm-fail");
    await drainForetagQueues();
    expect(must("rev", await adminClient().from("doc_share_revocations").select("id").eq("doc_id", docId))).toHaveLength(0);
  });
});
