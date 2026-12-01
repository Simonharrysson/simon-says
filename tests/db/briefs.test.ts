import { beforeAll, describe, expect, it } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { loadImportedHistory, saveImportedProtocol, setProtocolSubject } from "@/lib/history/store";
import { loadBriefHistory, loadStoredBriefs, saveBriefs } from "@/lib/history/briefs-store";
import { createOrg, joinOrg } from "@/lib/db/orgs";

// Briefs (0083) against the local stack: the subject column, the read path per viewer and tier,
// tiered storage (written by the service role only), the claim. Fictional data only.

describe.skipIf(!hasLocalSupabase)("briefs (0083)", () => {
  let admin: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let orgId: string;
  let protocolId: string;

  beforeAll(async () => {
    [admin, member, outsider] = await Promise.all([createTestUser("badmin"), createTestUser("bmember"), createTestUser("boutsider")]);
    const r = await createOrg(admin.db, "Lindgren Rådgivning");
    if (!r.ok) throw new Error("org setup failed");
    orgId = r.id;
    const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
    expect(await joinOrg(member.db, data!.invite_code as string)).toBe(orgId);
    const saved = await saveImportedProtocol(admin.db, {
      orgId,
      driveFileId: "doc-kvarnaaaaa",
      date: "2026-10-07",
      section: 0,
      sections: 1,
      dateFrom: "doc",
      items: [{ kind: "task", text: "Maja skickar en mall", topic: null, owner: "Maja Lindgren", done: false }],
    });
    if (!saved.ok) throw new Error(saved.message);
    protocolId = saved.id;
  });

  it("subject: admins set it, members cannot, names are kept", async () => {
    const denied = await member.db.rpc("set_history_protocol_subject", { p_org_id: orgId, p_protocol_id: protocolId, p_subject: "X" });
    expect(denied.error?.code).toBe("42501");
    await setProtocolSubject(admin.db, orgId, protocolId, "Bergvik Cykel");
    const h = await loadImportedHistory(member.db, orgId);
    expect(h[0].items[0]).toMatchObject({ owner: "Maja Lindgren" });
  });

  it("the read path: tree off → everyone reads the import (tier alla); tree on → admins only (tier admins), members get nothing from it", async () => {
    const svc = adminClient();
    await svc.from("orgs").update({ groups_enabled: false }).eq("id", orgId);
    const off = await loadBriefHistory(member.db, orgId, member.id);
    expect(off.tier).toBe("alla");
    expect(off.history.map((m) => m.id)).toEqual([protocolId]);
    expect(off.history[0].subject).toBe("Bergvik Cykel");
    await svc.from("orgs").update({ groups_enabled: true }).eq("id", orgId);
    try {
      const a = await loadBriefHistory(admin.db, orgId, admin.id);
      expect(a.tier).toBe("admins");
      expect(a.history.map((m) => m.id)).toEqual([protocolId]);
      const m = await loadBriefHistory(member.db, orgId, member.id);
      expect(m.tier).toBe("alla");
      expect(m.history).toEqual([]);
      expect(m.basis).not.toBe(a.basis);
    } finally {
      await svc.from("orgs").update({ groups_enabled: false }).eq("id", orgId);
    }
  });

  it("stored per tier: members read alla and their own, admins also admins; nobody but the service role writes", async () => {
    const brief = (s: string) => [{ subject: s, description: null, brief: "x", urgency: "later", next: null, watch: [], meetings: [] }];
    expect(await saveBriefs(orgId, "alla", "basis-alla-1", brief("Alla") as never, adminClient())).toBe(true);
    expect(await saveBriefs(orgId, "admins", "basis-admins-1", brief("Admins") as never, adminClient())).toBe(true);
    expect(await saveBriefs(orgId, `user:${member.id}`, "basis-user-1", brief("Medlemmens") as never, adminClient())).toBe(true);
    // A member's own client cannot write (no insert grant): briefs others read stay the server's.
    expect(await saveBriefs(orgId, "alla", "basis-alla-2", brief("Påhitt") as never, member.db)).toBe(false);

    expect((await loadStoredBriefs(member.db, orgId, "alla"))?.briefs[0].subject).toBe("Alla");
    expect(await loadStoredBriefs(member.db, orgId, "admins")).toBeNull();
    expect((await loadStoredBriefs(member.db, orgId, `user:${member.id}`))?.briefs[0].subject).toBe("Medlemmens");
    expect((await loadStoredBriefs(admin.db, orgId, "admins"))?.briefs[0].subject).toBe("Admins");
    expect(await loadStoredBriefs(admin.db, orgId, `user:${member.id}`)).toBeNull();
    expect(await loadStoredBriefs(outsider.db, orgId, "alla")).toBeNull();
  });

  it("claim: ok, then busy for the org for 2 minutes; outsiders refused", async () => {
    expect((await member.db.rpc("claim_history_brief", { p_org_id: orgId })).data).toBe("ok");
    expect((await admin.db.rpc("claim_history_brief", { p_org_id: orgId })).data).toBe("busy");
    expect((await outsider.db.rpc("claim_history_brief", { p_org_id: orgId })).error?.code).toBe("42501");
  });
});
