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
    const h = await loadImportedHistory(member.db, orgId, { userId: member.id, isAdmin: false });
    expect(h.meetings[0].items[0]).toMatchObject({ owner: "Maja Lindgren" });
  });

  it("the read path: tree off → everyone reads the import (tier alla); tree on → admins only (tier admins), members get nothing from it", async () => {
    const svc = adminClient();
    await svc.from("orgs").update({ groups_enabled: false }).eq("id", orgId);
    const off = await loadBriefHistory(member.db, orgId, member.id, false);
    expect(off.tier).toBe("alla");
    expect(off.history.map((m) => m.id)).toEqual([protocolId]);
    expect(off.history[0].subject).toBe("Bergvik Cykel");
    await svc.from("orgs").update({ groups_enabled: true }).eq("id", orgId);
    try {
      const a = await loadBriefHistory(admin.db, orgId, admin.id, true);
      expect(a.tier).toBe("admins");
      expect(a.history.map((m) => m.id)).toEqual([protocolId]);
      const m = await loadBriefHistory(member.db, orgId, member.id, false);
      expect(m.tier).toBe("alla");
      expect(m.history).toEqual([]);
      expect(m.basis).not.toBe(a.basis);
    } finally {
      await svc.from("orgs").update({ groups_enabled: false }).eq("id", orgId);
    }
  });

  it("stored per tier: members read alla; admins also admins; a user tier only by its user WHILE admin; only the service role writes", async () => {
    const svc = adminClient();
    const brief = (s: string) => [{ subject: s, description: null, brief: "x", urgency: "later", next: null, watch: [], meetings: [] }];
    expect(await saveBriefs(orgId, "alla", "v2:basis-alla-1", brief("Alla") as never, svc)).toBe(true);
    expect(await saveBriefs(orgId, "admins", "v2:basis-admins-1", brief("Admins") as never, svc)).toBe(true);
    expect(await saveBriefs(orgId, `user:${admin.id}`, "v2:basis-user-a", brief("Adminens egna") as never, svc)).toBe(true);
    expect(await saveBriefs(orgId, `user:${member.id}`, "v2:basis-user-m", brief("Medlemmens") as never, svc)).toBe(true);
    // A member's own client cannot write (no insert grant): briefs others read stay the server's.
    expect(await saveBriefs(orgId, "alla", "v2:basis-alla-2", brief("Påhitt") as never, member.db)).toBe(false);

    expect((await loadStoredBriefs(member.db, orgId, "alla"))?.briefs[0].subject).toBe("Alla");
    expect(await loadStoredBriefs(member.db, orgId, "admins")).toBeNull();
    // A non-admin never reads a user tier, not even one with their own id.
    expect(await loadStoredBriefs(member.db, orgId, `user:${member.id}`)).toBeNull();
    expect((await loadStoredBriefs(admin.db, orgId, "admins"))?.briefs[0].subject).toBe("Admins");
    expect((await loadStoredBriefs(admin.db, orgId, `user:${admin.id}`))?.briefs[0].subject).toBe("Adminens egna");
    expect(await loadStoredBriefs(admin.db, orgId, `user:${member.id}`)).toBeNull();
    expect(await loadStoredBriefs(outsider.db, orgId, "alla")).toBeNull();
    // Briefs from before 0086 (an unversioned basis) could state inferred statuses: never shown.
    expect(await saveBriefs(orgId, "admins", "basis-admins-old", brief("Försenat") as never, svc)).toBe(true);
    expect((await loadStoredBriefs(admin.db, orgId, "admins"))?.briefs).toEqual([]);
  });

  it("demotion: a user tier goes when its user stops being an admin (and is unreadable after)", async () => {
    const svc = adminClient();
    const brief = [{ subject: "Hemligt", description: null, brief: "x", urgency: "later", next: null, watch: [], meetings: [] }];
    await svc.from("org_members").update({ role: "admin" }).eq("org_id", orgId).eq("user_id", member.id);
    expect(await saveBriefs(orgId, `user:${member.id}`, "v2:basis-user-m2", brief as never, svc)).toBe(true);
    expect((await loadStoredBriefs(member.db, orgId, `user:${member.id}`))?.briefs[0].subject).toBe("Hemligt");
    await svc.from("org_members").update({ role: "member" }).eq("org_id", orgId).eq("user_id", member.id);
    expect(await loadStoredBriefs(member.db, orgId, `user:${member.id}`)).toBeNull();
    const { data } = await svc.from("history_briefs").select("tier").eq("org_id", orgId).eq("tier", `user:${member.id}`);
    expect(data).toEqual([]);
    // Other tiers stay.
    expect((await loadStoredBriefs(member.db, orgId, "alla"))?.briefs[0].subject).toBe("Alla");
  });

  it("claim: server only (service role); ok, then busy for the org; per-user limit; spend cap; outsiders refused", async () => {
    const svc = adminClient();
    // Not callable by a signed-in user.
    expect((await member.db.rpc("claim_history_brief", { p_org_id: orgId, p_user_id: member.id, p_cap_usd: 2 })).error).not.toBeNull();
    const first = (await svc.rpc("claim_history_brief", { p_org_id: orgId, p_user_id: member.id, p_cap_usd: 2 })).data as string;
    expect(first).toMatch(/^\d+$/);
    expect((await svc.rpc("claim_history_brief", { p_org_id: orgId, p_user_id: admin.id, p_cap_usd: 2 })).data).toBe("busy");
    // Past the busy window: the user's 4 per 24 h.
    await svc.from("history_brief_claims").update({ at: new Date(Date.now() - 10 * 60_000).toISOString() }).eq("org_id", orgId);
    for (let i = 0; i < 3; i++) {
      await svc.from("history_brief_claims").insert({ org_id: orgId, user_id: member.id, at: new Date(Date.now() - (20 + i) * 60_000).toISOString() });
    }
    expect((await svc.rpc("claim_history_brief", { p_org_id: orgId, p_user_id: member.id, p_cap_usd: 2 })).data).toBe("limit");
    // The briefs' spend cap (all orgs): a booked $2 stops the next build.
    await svc.from("history_brief_claims").update({ usd: 2 }).eq("id", Number(first));
    expect((await svc.rpc("claim_history_brief", { p_org_id: orgId, p_user_id: admin.id, p_cap_usd: 2 })).data).toBe("spend");
    expect((await svc.rpc("claim_history_brief", { p_org_id: orgId, p_user_id: outsider.id, p_cap_usd: 2 })).error?.code).toBe("42501");
    await svc.from("history_brief_claims").delete().eq("org_id", orgId);
  });

  it("names from an Admins import never reach anything every member gets (shared readers, alla tier)", async () => {
    const svc = adminClient();
    const saved = await saveImportedProtocol(admin.db, {
      orgId,
      driveFileId: "doc-gunnaraaaa",
      date: "2026-10-20",
      section: 0,
      sections: 1,
      dateFrom: "doc",
      audience: "admins",
      items: [{ kind: "task", text: "Gunnar ringer revisorn", topic: null, owner: "Gunnar", done: false }],
    });
    if (!saved.ok) throw new Error(saved.message);
    try {
      // The shared reader (goals' alla tier, the agenda Doc's carried tasks, "Mål att ta upp"): no Gunnar.
      const shared = await loadImportedHistory(svc, orgId, null as never);
      expect(JSON.stringify(shared.meetings)).not.toMatch(/Gunnar/);
      expect(shared.tier).toBe("alla");
      // A member's briefs (alla tier): no Gunnar.
      const m = await loadBriefHistory(member.db, orgId, member.id, false);
      expect(m.tier).toBe("alla");
      expect(JSON.stringify(m.history)).not.toMatch(/Gunnar/);
      // An admin's briefs include it, and so are stored as the admins tier, never alla.
      const a = await loadBriefHistory(admin.db, orgId, admin.id, true);
      expect(a.tier).toBe("admins");
      expect(JSON.stringify(a.history)).toMatch(/Gunnar/);
      // Stored alla goals never come from it: the admin's own read is the admins tier.
      const goalsRead = await loadImportedHistory(admin.db, orgId, { userId: admin.id, isAdmin: true });
      expect(goalsRead.tier).toBe("admins");
    } finally {
      await svc.from("history_protocols").delete().eq("id", saved.id);
    }
  });
});
