import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { testEnv } from "@/test/env";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";

// Förbered möte, in the app (0096), against the real database: who writes a prepared agenda (the
// start's rule: a member of the org), who reads it (the meetings rule: a Privat möte's agenda is
// its preparer's and the admins'), what nobody but the server writes (the preparer, "used"), and
// prepare → start → the meeting's outline is the agenda, the prep used once. Every Google entry
// point refuses: nothing goes to Google. Fictional data.

const g = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("@/lib/google/client", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/google/client")>();
  return {
    ...mod,
    getGoogleAuth: async (userId: string) => {
      g.calls.push("getGoogleAuth");
      throw new mod.GoogleAuthLostError(userId, "no Google in this test");
    },
  };
});

const ITEMS = [
  { id: "f:1", label: "Godkänn dagordning", role: "procedural" },
  { id: "followup", label: "Från förra veckan", role: "followup" },
  { id: "a:budget", label: "Budget för våren", role: "topic", note: "Anna visar siffrorna" },
  { id: "f:3", label: "Övrigt", role: "other" },
];

const day = (days: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Stockholm", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + days * 86_400_000));

describe.skipIf(!hasLocalSupabase)("meeting_preps (0096)", () => {
  let admin: TestUser;
  let member: TestUser;
  let other: TestUser;
  let outsider: TestUser;
  let orgId: string;
  let store: typeof import("@/lib/prep/store");
  let startMeeting: typeof import("@/lib/meetings/start").startMeeting;
  const as = (u: TestUser) => ({ id: u.id, email: u.email });
  const created = (date: string) => async () => ({ date, time: null, title: null });

  beforeAll(async () => {
    Object.assign(process.env, testEnv, {
      SUPABASE_URL: process.env.LOCAL_SUPABASE_API_URL,
      SUPABASE_ANON_KEY: process.env.LOCAL_SUPABASE_ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY,
    });
    store = await import("@/lib/prep/store");
    ({ startMeeting } = await import("@/lib/meetings/start"));
    const { createOrg, joinOrg } = await import("@/lib/db/orgs");
    [admin, member, other, outsider] = await Promise.all([createTestUser("mp-ordf"), createTestUser("mp-medlem"), createTestUser("mp-kassor"), createTestUser("mp-ute")]);
    const r = await createOrg(admin.db, "Kafé Lärkan (test)");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
    const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
    expect(await joinOrg(member.db, data!.invite_code as string)).toBe(orgId);
    expect(await joinOrg(other.db, data!.invite_code as string)).toBe(orgId);
  });

  afterEach(async () => {
    // One live meeting per förening: end whatever a test started.
    await adminClient().from("meetings").update({ status: "done", end_status: "done", ended_at: new Date().toISOString() }).eq("org_id", orgId).eq("status", "live");
  });

  it("a member (not an admin) prepares; every member reads it; an outsider neither reads nor writes", async () => {
    const date = day(2);
    const res = await store.savePrep(member.db, orgId, `date:${date}`, { items: ITEMS as never, time: "18:00", created: created(date) });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.prep).toMatchObject({ meeting_date: date, meeting_time: "18:00", private: false, group_id: null, prepared_by: member.id, used_meeting_id: null });
    expect(res.prep.items.map((i) => i.label)).toEqual(ITEMS.map((i) => i.label));
    expect((await store.upcomingPreps(admin.db, orgId, day(0))).map((p) => p.id)).toContain(res.prep.id);
    expect((await store.upcomingPreps(other.db, orgId, day(0))).map((p) => p.id)).toContain(res.prep.id);
    expect(await store.upcomingPreps(outsider.db, orgId, day(0))).toEqual([]);

    // Saving again edits the same row (autosave), by anyone who may start: the admin here.
    const again = await store.savePrep(admin.db, orgId, `date:${date}`, { items: ITEMS.slice(0, 2) as never, created: created(date) });
    expect(again.ok && again.prep.id).toBe(res.prep.id);
    expect(again.ok && again.prep.prepared_by).toBe(member.id);

    // An outsider: refused on insert, and their update reaches no row.
    expect(await store.savePrep(outsider.db, orgId, `date:${day(3)}`, { items: ITEMS as never, created: created(day(3)) })).toMatchObject({ ok: false });
    const { data: hit } = await outsider.db.from("meeting_preps").update({ items: [] }).eq("id", res.prep.id).select("id");
    expect(hit ?? []).toHaveLength(0);
    const { data: gone } = await outsider.db.from("meeting_preps").delete().eq("id", res.prep.id).select("id");
    expect(gone ?? []).toHaveLength(0);
  });

  it("only the server writes who prepared it and which meeting used it", async () => {
    const forged = await member.db.from("meeting_preps").insert({ org_id: orgId, slot: `date:${day(4)}`, meeting_date: day(4), items: [], prepared_by: admin.id });
    expect(forged.error).not.toBeNull();
    const { data: meeting } = await adminClient().from("meetings").insert({ org_id: orgId, started_by: admin.id, doc_id: null, notes_tab_id: null, status: "done" }).select("id").single();
    const used = await member.db.from("meeting_preps").insert({ org_id: orgId, slot: `date:${day(4)}`, meeting_date: day(4), items: [], used_meeting_id: meeting!.id });
    expect(used.error).not.toBeNull();
    const ok = await store.savePrep(member.db, orgId, `date:${day(4)}`, { items: [], created: created(day(4)) });
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    const { data: moved } = await member.db.from("meeting_preps").update({ used_meeting_id: meeting!.id }).eq("id", ok.prep.id).select("id");
    expect(moved).toBeNull();
  });

  it("a Privat möte's agenda: its preparer and the admins read it, other members never; no collision with theirs", async () => {
    const date = day(5);
    // The editor prepares the whole org's agenda: a person can't make a private or a group's one yet.
    const refused = await member.db.from("meeting_preps").insert({ org_id: orgId, slot: `date:${date}`, meeting_date: date, private: true, items: [] });
    expect(refused.error).not.toBeNull();
    // The server's (a later editor's) private agenda of the member's.
    const { data: mine, error } = await adminClient()
      .from("meeting_preps")
      .insert({ org_id: orgId, slot: `date:${date}`, meeting_date: date, private: true, prepared_by: member.id, items: [{ id: "a:x", label: "Hemlig punkt", role: "topic" }] })
      .select("id")
      .single();
    expect(error).toBeNull();
    const ids = async (u: TestUser) => (await store.prepsOn(u.db, orgId, date)).map((p) => p.id);
    expect(await ids(member)).toContain(mine!.id);
    expect(await ids(admin)).toContain(mine!.id);
    expect(await ids(other)).not.toContain(mine!.id);
    const { data: hit } = await other.db.from("meeting_preps").update({ items: [] }).eq("id", mine!.id).select("id");
    expect(hit ?? []).toHaveLength(0);
    // The other member prepares the shared agenda of the same day: no clash with the private one.
    const shared = await store.savePrep(other.db, orgId, `date:${date}`, { items: ITEMS as never, created: created(date) });
    expect(shared.ok).toBe(true);
    // And can't start from the private one (RLS hides it): refused before anything is written.
    const res = await startMeeting(other.db, as(other), orgId, "started", { prepId: mine!.id });
    expect(res).toMatchObject({ ok: false, error: "prep_gone" });
  });

  it("prepare → start: the meeting's outline is the agenda (notes kept), the prep used once; no Google call", async () => {
    g.calls = [];
    const today = day(0);
    const saved = await store.savePrep(member.db, orgId, `date:${today}`, { items: ITEMS as never, created: created(today) });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const res = await startMeeting(member.db, as(member), orgId, "started", { prepId: saved.prep.id });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const { data: meeting } = await adminClient().from("meetings").select("doc_id, layout, agenda_outline, agenda_roles").eq("id", res.meetingId).single();
    expect(meeting).toMatchObject({ doc_id: null, layout: "format" });
    expect(meeting!.agenda_outline).toEqual([
      { key: "ag-1", label: "Godkänn dagordning", role: "procedural" },
      { key: "ag-2", label: "Från förra veckan", role: "followup" },
      { key: "ag-3", label: "Budget för våren", role: "topic", note: "Anna visar siffrorna" },
      { key: "ag-4", label: "Övrigt", role: "other" },
    ]);
    expect(meeting!.agenda_roles).toMatchObject({ "ag-2": "followup" });
    const { data: prep } = await adminClient().from("meeting_preps").select("used_meeting_id").eq("id", saved.prep.id).single();
    expect(prep!.used_meeting_id).toBe(res.meetingId);
    expect(g.calls).toEqual([]);

    // Used: no longer offered, no longer edited (a stale editor's save reaches no row), never
    // started from again; the day's slot is free for a second meeting.
    expect((await store.prepsOn(member.db, orgId, today)).map((p) => p.id)).not.toContain(saved.prep.id);
    const { data: stale } = await member.db.from("meeting_preps").update({ items: [] }).eq("id", saved.prep.id).select("id");
    expect(stale ?? []).toHaveLength(0);
    const second = await store.savePrep(member.db, orgId, `date:${today}`, { items: ITEMS.slice(0, 2) as never, created: created(today) });
    expect(second.ok && second.prep.id).not.toBe(saved.prep.id);
    await adminClient().from("meetings").update({ status: "done", end_status: "done", ended_at: new Date().toISOString() }).eq("id", res.meetingId);
    expect(await startMeeting(admin.db, as(admin), orgId, "started", { prepId: saved.prep.id })).toMatchObject({ ok: false, error: "prep_gone" });
  });

  it("a Företag prepares too (no förening/företag difference): its start begins from the agenda", async () => {
    const vd = await createTestUser("mp-vd");
    const { data: companyId, error } = await adminClient().rpc("create_foretag", { p_user: vd.id, p_name: `Ramlösa Bygg ${Date.now().toString(36)}`, p_root_name: "Ledning", p_person_name: "Vera Dahl" });
    expect(error).toBeNull();
    const today = day(0);
    const saved = await store.savePrep(vd.db, companyId as string, `date:${today}`, { items: ITEMS as never, created: created(today) });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const res = await startMeeting(vd.db, as(vd), companyId as string, "started", { prepId: saved.prep.id, groupId: null });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const { data: meeting } = await adminClient().from("meetings").select("agenda_outline").eq("id", res.meetingId).single();
    expect((meeting!.agenda_outline as { label: string }[]).map((o) => o.label)).toEqual(ITEMS.map((i) => i.label));
    await adminClient().from("meetings").update({ status: "done", end_status: "done", ended_at: new Date().toISOString() }).eq("id", res.meetingId);
  });
});
