import { beforeAll, describe, expect, it } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import { historySummary, loadImportedHistory, saveImportedProtocol, setProtocolDate } from "@/lib/history/store";
import { createOrg, joinOrg } from "@/lib/db/orgs";
import { listGoals } from "@/lib/dashboard/load";

// Imported protocols (0032) against the local stack. Fictional data only.

const items = (text: string) => [
  { kind: "topic", text: "Spelkafé", topic: null, owner: null, done: null },
  { kind: "decision", text, topic: "Spelkafé", owner: null, done: null },
  { kind: "task", text: "Kontakta biblioteket", topic: "Spelkafé", owner: "Eventansvarig", done: false },
] as const;

describe.skipIf(!hasLocalSupabase)("imported protocols (0032)", () => {
  let admin: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let orgId: string;
  const as = (u: TestUser) => ({ userId: u.id, isAdmin: u === admin });

  beforeAll(async () => {
    [admin, member, outsider] = await Promise.all([createTestUser("hadmin"), createTestUser("hmember"), createTestUser("houtsider")]);
    const r = await createOrg(admin.db, "Brädspelsföreningen Rutan");
    if (!r.ok) throw new Error("org setup failed");
    orgId = r.id;
    const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
    expect(await joinOrg(member.db, data!.invite_code as string)).toBe(orgId);
  });

  it("save: admin stores, a re-import of the same Doc replaces it, members read, outsiders do not", async () => {
    const a = await saveImportedProtocol(admin.db, { orgId, driveFileId: "doc-aaaaaaaaaa", date: "2025-09-02", section: 0, sections: 1, dateFrom: "doc", items: [...items("Starta spelkafé")] });
    expect(a.ok).toBe(true);
    await saveImportedProtocol(admin.db, { orgId, driveFileId: "doc-bbbbbbbbbb", date: "2025-08-26", section: 0, sections: 1, dateFrom: "file", items: [...items("Första beslutet")] });
    const again = await saveImportedProtocol(admin.db, { orgId, driveFileId: "doc-aaaaaaaaaa", date: "2025-09-02", section: 0, sections: 1, dateFrom: "doc", items: [...items("Starta spelkafé, version 2")] });
    expect(again.ok).toBe(true);

    expect(await historySummary(member.db, orgId)).toEqual({ count: 2, first: "2025-08-26", last: "2025-09-02" });
    const h = await loadImportedHistory(member.db, orgId, as(member));
    expect(h.tier).toBe("alla");
    expect(h.meetings.map((m) => m.date)).toEqual(["2025-08-26", "2025-09-02"]);
    expect(h.meetings[1].items).toEqual([...items("Starta spelkafé, version 2")]);
    expect(await historySummary(outsider.db, orgId)).toEqual({ count: 0, first: null, last: null });
  });

  it("rows from before 0082 (no audience), tree on: admins only (tier admins), even through the service role; tree off brings them back to everyone", async () => {
    const svc = adminClient();
    const before = (await loadImportedHistory(svc, orgId, as(member))).meetings;
    expect(before.length).toBeGreaterThan(0);
    await svc.from("orgs").update({ groups_enabled: true }).eq("id", orgId);
    try {
      expect(await loadImportedHistory(svc, orgId, as(member))).toEqual({ meetings: [], tier: "alla" });
      expect((await loadImportedHistory(member.db, orgId, as(member))).meetings).toEqual([]);
      expect(((await member.db.from("history_items").select("text").eq("org_id", orgId)).data ?? []).length).toBe(0);
      const forAdmin = await loadImportedHistory(admin.db, orgId, as(admin));
      expect(forAdmin.meetings.length).toBe(before.length);
      expect(forAdmin.tier).toBe("admins");
    } finally {
      await svc.from("orgs").update({ groups_enabled: false }).eq("id", orgId);
    }
    expect((await loadImportedHistory(svc, orgId, as(member))).meetings.length).toBe(before.length);
    expect((await loadImportedHistory(member.db, orgId, as(member))).meetings.length).toBe(before.length);
  });

  it("members cannot save or clear, nobody writes the tables directly, bad input refused", async () => {
    const denied = await saveImportedProtocol(member.db, { orgId, driveFileId: "doc-cccccccccc", date: "2025-09-09", section: 0, sections: 1, dateFrom: "doc", items: [] });
    expect(denied).toMatchObject({ ok: false, code: "42501" });
    expect((await member.db.rpc("clear_history_protocols", { p_org_id: orgId })).error?.code).toBe("42501");
    const ins = await admin.db.from("history_protocols").insert({ org_id: orgId, drive_file_id: "doc-dddddddddd", meeting_date: "2025-01-01", date_from: "doc" });
    expect(ins.error).not.toBeNull();
    const badKind = await saveImportedProtocol(admin.db, {
      orgId,
      driveFileId: "doc-eeeeeeeeee",
      date: "2025-09-09",
      section: 0,
      sections: 1,
      dateFrom: "doc",
      items: [{ kind: "rant" as never, text: "x", topic: null, owner: null, done: null }],
    });
    expect(badKind.ok).toBe(false);
    const badId = await saveImportedProtocol(admin.db, { orgId, driveFileId: "x", date: "2025-09-09", section: 0, sections: 1, dateFrom: "doc", items: [] });
    expect(badId.ok).toBe(false);
    expect((await historySummary(admin.db, orgId)).count).toBe(2);
  });

  it("a running Doc: one row per section; a re-import with fewer sections drops the extra ones; future dates refused", async () => {
    const save = (section: number, sections: number, date: string) =>
      saveImportedProtocol(admin.db, { orgId, driveFileId: "doc-running01", section, sections, date, dateFrom: "doc", items: [...items(`Möte ${section}`)] });
    for (let k = 0; k < 3; k++) expect((await save(k, 3, `2025-10-0${k + 1}`)).ok).toBe(true);
    expect((await historySummary(admin.db, orgId)).count).toBe(5);
    // The Doc now splits into 2: saving section 0 of 2 removes section 2.
    expect((await save(0, 2, "2025-10-01")).ok).toBe(true);
    expect((await historySummary(admin.db, orgId)).count).toBe(4);
    expect((await save(0, 2, "2099-01-01")).ok).toBe(false);
    expect((await save(2, 2, "2025-10-01")).ok).toBe(false);
    // Back to the two plain Docs for the next tests.
    const { data } = await adminClient().from("history_protocols").select("id").eq("drive_file_id", "doc-running01");
    for (const r of data ?? []) await adminClient().from("history_protocols").delete().eq("id", r.id);
  });

  it("set_history_protocol_date: admin corrects a file date (date_from admin), member denied, no future dates", async () => {
    const { data } = await adminClient().from("history_protocols").select("id").eq("org_id", orgId).eq("drive_file_id", "doc-bbbbbbbbbb").single();
    const pid = data!.id as string;
    expect(await setProtocolDate(member.db, orgId, pid, "2025-08-20")).toEqual({ ok: false, code: "42501" });
    expect((await setProtocolDate(admin.db, orgId, pid, "2099-08-20")).ok).toBe(false);
    expect(await setProtocolDate(admin.db, orgId, pid, "2025-08-20")).toEqual({ ok: true, code: null });
    const row = await adminClient().from("history_protocols").select("meeting_date, date_from").eq("id", pid).single();
    expect(row.data).toEqual({ meeting_date: "2025-08-20", date_from: "admin" });
  });

  it("claim_history_import: admins only, 60 per 24 h; only the service role gives a claim back", async () => {
    expect((await member.db.rpc("claim_history_import", { p_org_id: orgId })).error?.code).toBe("42501");
    const rows = Array.from({ length: 59 }, () => ({ org_id: orgId }));
    await adminClient().from("history_import_claims").insert(rows);
    const last = (await admin.db.rpc("claim_history_import", { p_org_id: orgId })).data;
    expect(typeof last).toBe("number");
    expect((await admin.db.rpc("claim_history_import", { p_org_id: orgId })).data).toBeNull();
    // Only the server (service role) gives a claim back: an admin's browser cannot lift the cap.
    expect((await member.db.rpc("release_history_import", { p_org_id: orgId, p_claim_id: last })).error).not.toBeNull();
    expect((await admin.db.rpc("release_history_import", { p_org_id: orgId, p_claim_id: last })).error).not.toBeNull();
    expect((await adminClient().rpc("release_history_import", { p_org_id: orgId, p_claim_id: last })).data).toBe(true);
    expect(typeof (await admin.db.rpc("claim_history_import", { p_org_id: orgId })).data).toBe("number");
    expect((await admin.db.from("history_import_claims").select("id")).error).not.toBeNull();
  });

  it("clear: admin removes every imported protocol and its items", async () => {
    const { data, error } = await admin.db.rpc("clear_history_protocols", { p_org_id: orgId });
    expect(error).toBeNull();
    expect(data).toBe(2);
    expect((await loadImportedHistory(admin.db, orgId, as(admin))).meetings).toEqual([]);
    const { count } = await adminClient().from("history_items").select("*", { count: "exact", head: true }).eq("org_id", orgId);
    expect(count).toBe(0);
  });
});

describe.skipIf(!hasLocalSupabase)("who sees an import, and the goals made from it (0082)", () => {
  let importer: TestUser;
  let otherAdmin: TestUser;
  let member: TestUser;
  let orgId: string;
  const svc = () => adminClient();
  const ids: Record<string, string> = {};
  const as = (u: TestUser) => ({ userId: u.id, isAdmin: u !== member });

  const texts = async (u: TestUser) => (await loadImportedHistory(u.db, orgId, as(u))).meetings.flatMap((m) => m.items.map((i) => i.text)).sort();
  const textsSvc = async (u: TestUser) => (await loadImportedHistory(svc(), orgId, as(u))).meetings.flatMap((m) => m.items.map((i) => i.text)).sort();
  const itemTexts = async (u: TestUser) => ((await u.db.from("history_items").select("text").eq("org_id", orgId)).data ?? []).map((r) => r.text as string).sort();
  const goalTitles = async (u: TestUser) => (await listGoals(u.db, orgId, as(u))).map((g) => g.title);
  const goalTitlesSvc = async (u: TestUser) => (await listGoals(svc(), orgId, as(u))).map((g) => g.title);
  const setGoals = (u: TestUser, tier: string, title: string) => u.db.rpc("set_org_goals", { p_org_id: orgId, p_goals: [{ title }], p_tier: tier });

  beforeAll(async () => {
    [importer, otherAdmin, member] = await Promise.all([createTestUser("aimporter"), createTestUser("aotheradmin"), createTestUser("amember")]);
    const r = await createOrg(importer.db, "Schackklubben Löparen");
    if (!r.ok) throw new Error("org setup failed");
    orgId = r.id;
    const { data } = await svc().from("orgs").select("invite_code").eq("id", orgId).single();
    expect(await joinOrg(member.db, data!.invite_code as string)).toBe(orgId);
    expect(await joinOrg(otherAdmin.db, data!.invite_code as string)).toBe(orgId);
    await svc().from("org_members").update({ role: "admin" }).eq("org_id", orgId).eq("user_id", otherAdmin.id);
    for (const [audience, day] of [["me", "01"], ["admins", "02"], ["org", "03"]] as const) {
      const saved = await saveImportedProtocol(importer.db, {
        orgId,
        driveFileId: `doc-aud-${audience}-xxxx`,
        date: `2025-03-${day}`,
        section: 0,
        sections: 1,
        dateFrom: "doc",
        items: [{ kind: "decision", text: `Beslut ${audience}`, topic: null, owner: null, done: null }],
        audience,
      });
      if (!saved.ok) throw new Error(saved.message);
      ids[audience] = saved.id;
    }
  });

  it("stores the pick on the protocol; a bad audience is refused", async () => {
    const { data } = await svc().from("history_protocols").select("id, audience").eq("org_id", orgId);
    expect(Object.fromEntries((data ?? []).map((r) => [r.id, r.audience]))).toEqual({ [ids.me]: "me", [ids.admins]: "admins", [ids.org]: "org" });
    const bad = await importer.db.rpc("save_history_protocol", {
      p_org_id: orgId,
      p_drive_file_id: "doc-aud-bad-xxxx",
      p_section: 0,
      p_sections: 1,
      p_meeting_date: "2025-03-04",
      p_date_from: "doc",
      p_items: [],
      p_audience: "world",
    });
    expect(bad.error?.code).toBe("22023");
  });

  it("Bara jag: only the importer; Admins: the admins; Alla: every member (RLS and the server filter alike)", async () => {
    for (const read of [texts, textsSvc]) {
      expect(await read(importer)).toEqual(["Beslut admins", "Beslut me", "Beslut org"]);
      expect(await read(otherAdmin)).toEqual(["Beslut admins", "Beslut org"]);
      expect(await read(member)).toEqual(["Beslut org"]);
    }
    expect(await itemTexts(importer)).toEqual(["Beslut admins", "Beslut me", "Beslut org"]);
    expect(await itemTexts(otherAdmin)).toEqual(["Beslut admins", "Beslut org"]);
    expect(await itemTexts(member)).toEqual(["Beslut org"]);
    expect((await historySummary(member.db, orgId)).count).toBe(1);
  });

  it("what is made from it inherits the most specific audience: the importer's own tier, admins, alla", async () => {
    expect((await loadImportedHistory(importer.db, orgId, as(importer))).tier).toBe(`user:${importer.id}`);
    expect((await loadImportedHistory(otherAdmin.db, orgId, as(otherAdmin))).tier).toBe("admins");
    expect((await loadImportedHistory(member.db, orgId, as(member))).tier).toBe("alla");
  });

  it("goals per tier: each viewer reads the most specific set they may (RLS and the server pick alike)", async () => {
    expect((await setGoals(importer, "alla", "Mål för alla")).error).toBeNull();
    expect((await setGoals(importer, "admins", "Mål för admins")).error).toBeNull();
    expect((await setGoals(importer, `user:${importer.id}`, "Mål från Bara jag")).error).toBeNull();
    for (const read of [goalTitles, goalTitlesSvc]) {
      expect(await read(importer)).toEqual(["Mål från Bara jag"]);
      expect(await read(otherAdmin)).toEqual(["Mål för admins"]);
      expect(await read(member)).toEqual(["Mål för alla"]);
    }
    // Nobody writes another user's tier; members write none; the old signature writes 'alla' only.
    expect((await setGoals(otherAdmin, `user:${importer.id}`, "Kapat")).error?.code).toBe("22023");
    expect((await setGoals(member, "alla", "Medlem")).error?.code).toBe("42501");
    expect((await importer.db.rpc("set_org_goals", { p_org_id: orgId, p_goals: [{ title: "Nytt för alla" }] })).error).toBeNull();
    expect(await goalTitles(member)).toEqual(["Nytt för alla"]);
    expect(await goalTitles(importer)).toEqual(["Mål från Bara jag"]);
  });

  it("demotion: the user tier stays stored (0095: goals are never deleted) but no Admins-derived content stays readable", async () => {
    expect((await setGoals(otherAdmin, `user:${otherAdmin.id}`, "Mål från Admins-protokoll")).error).toBeNull();
    expect(await goalTitles(otherAdmin)).toEqual(["Mål från Admins-protokoll"]);
    await svc().from("org_members").update({ role: "member" }).eq("org_id", orgId).eq("user_id", otherAdmin.id);
    try {
      const { count } = await svc().from("org_goals").select("id", { count: "exact", head: true }).eq("org_id", orgId).eq("tier", `user:${otherAdmin.id}`);
      expect(count).toBe(1);
      const demoted = { userId: otherAdmin.id, isAdmin: false };
      expect((await listGoals(otherAdmin.db, orgId, demoted)).map((g) => g.title)).toEqual(["Nytt för alla"]);
      expect((await listGoals(svc(), orgId, demoted)).map((g) => g.title)).toEqual(["Nytt för alla"]);
      expect((await loadImportedHistory(otherAdmin.db, orgId, demoted)).meetings.flatMap((m) => m.items.map((i) => i.text))).toEqual(["Beslut org"]);
      expect(((await otherAdmin.db.from("history_items").select("text").eq("org_id", orgId)).data ?? []).map((r) => r.text)).toEqual(["Beslut org"]);
    } finally {
      await svc().from("org_members").update({ role: "admin" }).eq("org_id", orgId).eq("user_id", otherAdmin.id);
    }
  });

  it("leaving the org deletes the personal tier (0095, GDPR); the org's own goals stay", async () => {
    expect((await setGoals(otherAdmin, `user:${otherAdmin.id}`, "Går snart")).error).toBeNull();
    const before = (await svc().from("org_goals").select("id", { count: "exact", head: true }).eq("org_id", orgId).neq("tier", `user:${otherAdmin.id}`)).count;
    await svc().from("org_members").delete().eq("org_id", orgId).eq("user_id", otherAdmin.id);
    const { count } = await svc().from("org_goals").select("id", { count: "exact", head: true }).eq("org_id", orgId).eq("tier", `user:${otherAdmin.id}`);
    expect(count).toBe(0);
    expect((await svc().from("org_goals").select("id", { count: "exact", head: true }).eq("org_id", orgId).neq("tier", `user:${otherAdmin.id}`)).count).toBe(before);
    await svc().from("org_members").insert({ org_id: orgId, user_id: otherAdmin.id, role: "admin" });
  });

  it("an outsider reads nothing", async () => {
    const outsider = await createTestUser("aoutsider");
    expect(await texts(outsider)).toEqual([]);
    expect(await itemTexts(outsider)).toEqual([]);
    expect(await goalTitles(outsider)).toEqual([]);
  });

  it("removing the imported protocols never removes a goal, of any tier (0095)", async () => {
    expect((await importer.db.rpc("clear_history_protocols", { p_org_id: orgId })).error).toBeNull();
    expect(await goalTitles(importer)).toEqual(["Mål från Bara jag"]);
    expect(await goalTitles(otherAdmin)).toEqual(["Mål för admins"]);
    expect(await goalTitles(member)).toEqual(["Nytt för alla"]);
    const { data } = await svc().from("org_goals").select("tier").eq("org_id", orgId);
    expect((data ?? []).map((r) => r.tier).sort()).toEqual(["admins", "alla", `user:${importer.id}`].sort());
  });
});
