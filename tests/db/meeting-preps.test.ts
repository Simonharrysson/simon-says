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
    expect(res.prep).toMatchObject({ meeting_date: date, meeting_time: "18:00", private: false, group_id: null, prepared_by: member.id, used_at: null });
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

  it("only the server writes who prepared it, which meeting used it, the day and the title", async () => {
    const forged = await member.db.from("meeting_preps").insert({ org_id: orgId, slot: `date:${day(4)}`, items: [], prepared_by: admin.id });
    expect(forged.error).not.toBeNull();
    const { data: meeting } = await adminClient().from("meetings").insert({ org_id: orgId, started_by: admin.id, doc_id: null, notes_tab_id: null, status: "done" }).select("id").single();
    const used = await member.db.from("meeting_preps").insert({ org_id: orgId, slot: `date:${day(4)}`, items: [], used_meeting_id: meeting!.id });
    expect(used.error).not.toBeNull();
    const usedAt = await member.db.from("meeting_preps").insert({ org_id: orgId, slot: `date:${day(4)}`, items: [], used_at: new Date().toISOString() });
    expect(usedAt.error).not.toBeNull();
    for (const extra of [{ meeting_date: day(9) }, { title: "Hittat på" }]) {
      expect((await member.db.from("meeting_preps").insert({ org_id: orgId, slot: `date:${day(4)}`, items: [], ...extra })).error).not.toBeNull();
    }
    const ok = await store.savePrep(member.db, orgId, `date:${day(4)}`, { items: [], created: created(day(4)) });
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    // A date's day is its slot's, whatever else happens.
    expect(ok.prep.meeting_date).toBe(day(4));
    const { data: moved } = await member.db.from("meeting_preps").update({ used_meeting_id: meeting!.id }).eq("id", ok.prep.id).select("id");
    expect(moved).toBeNull();
    for (const extra of [{ meeting_date: day(9) }, { title: "Hittat på" }, { used_at: new Date().toISOString() }]) {
      expect((await member.db.from("meeting_preps").update(extra).eq("id", ok.prep.id).select("id")).error).not.toBeNull();
    }
    // Readers never see which meeting used a prep (a meeting they may not see): used_at says enough.
    expect((await member.db.from("meeting_preps").select("used_meeting_id").eq("id", ok.prep.id)).error).not.toBeNull();
  });

  it("a calendar event's day, time and title are the server's (read from the calendar), never the client's", async () => {
    const res = await store.savePrep(member.db, orgId, "event:ev0096test", { items: ITEMS as never, created: async () => ({ date: day(6), time: "18:30", title: "Styrelsemöte" }) });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.prep).toMatchObject({ meeting_date: day(6), meeting_time: "18:30", title: "Styrelsemöte" });
    // A client's own insert of an event slot starts on today, no time, no title.
    const { data: own } = await member.db.from("meeting_preps").insert({ org_id: orgId, slot: "event:ev0096other", items: [], meeting_time: "07:00" }).select("meeting_date, meeting_time, title").single();
    expect(own).toEqual({ meeting_date: day(0), meeting_time: null, title: null });
    // And can't move an event's time.
    await member.db.from("meeting_preps").update({ meeting_time: "06:00" }).eq("id", res.prep.id);
    expect((await store.prepById(member.db, orgId, res.prep.id))?.meeting_time).toBe("18:30");
  });

  it("event A never takes event B's agenda on the same day; a start without an event never takes an event's", async () => {
    const today = day(0);
    const b = await store.savePrep(admin.db, orgId, "event:evB0096", { items: ITEMS as never, created: async () => ({ date: today, time: "19:00", title: "Möte B" }) });
    expect(b.ok).toBe(true);
    if (!b.ok) return;
    expect(await startMeeting(admin.db, as(admin), orgId, "started", { prepId: b.prep.id, calendarEventId: "evA0096" })).toMatchObject({ ok: false, error: "prep_other_meeting" });
    expect(await startMeeting(admin.db, as(admin), orgId, "started", { prepId: b.prep.id })).toMatchObject({ ok: false, error: "prep_other_meeting" });
    // Refused before anything was written: no meeting, the agenda unused.
    expect((await adminClient().from("meetings").select("id").eq("org_id", orgId).eq("status", "live")).data ?? []).toHaveLength(0);
    expect((await adminClient().from("meeting_preps").select("used_at").eq("id", b.prep.id).single()).data!.used_at).toBeNull();
    await adminClient().from("meeting_preps").delete().eq("id", b.prep.id);
  });

  it("a Privat möte's agenda: its preparer and the admins read it, other members never; no collision with theirs", async () => {
    const date = day(5);
    // The editor prepares the whole org's agenda: a person can't make a private or a group's one yet.
    const refused = await member.db.from("meeting_preps").insert({ org_id: orgId, slot: `date:${date}`, private: true, items: [] });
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
    const { data: prep } = await adminClient().from("meeting_preps").select("used_meeting_id, used_at").eq("id", saved.prep.id).single();
    expect(prep!.used_meeting_id).toBe(res.meetingId);
    expect(prep!.used_at).not.toBeNull();
    expect(g.calls).toEqual([]);

    // Used: no longer offered, no longer edited (a stale editor's save reaches no row), never
    // started from again; the day's slot is free for a second meeting.
    expect((await store.prepsOn(member.db, orgId, today)).map((p) => p.id)).not.toContain(saved.prep.id);
    const { data: stale } = await member.db.from("meeting_preps").update({ items: [] }).eq("id", saved.prep.id).select("id");
    expect(stale ?? []).toHaveLength(0);
    const second = await store.savePrep(member.db, orgId, `date:${today}`, { items: ITEMS.slice(0, 2) as never, created: created(today) });
    expect(second.ok && second.prep.id).not.toBe(saved.prep.id);

    // The meeting that used it is deleted: the prep stays used (never reopened, so no clash with
    // the day's open one either).
    expect((await adminClient().from("meetings").delete().eq("id", res.meetingId)).error).toBeNull();
    const { data: after } = await adminClient().from("meeting_preps").select("used_meeting_id, used_at").eq("id", saved.prep.id).single();
    expect(after).toMatchObject({ used_meeting_id: null });
    expect(after!.used_at).not.toBeNull();
    // (The event test's own row is on today too: only the day's slot is asked about here.)
    expect((await store.prepsOn(member.db, orgId, today)).filter((p) => p.slot === `date:${today}`).map((p) => p.id)).toEqual([second.ok ? second.prep.id : ""]);
    // A stale admin write can't reopen it either.
    await adminClient().from("meeting_preps").update({ used_at: null }).eq("id", saved.prep.id);
    expect((await adminClient().from("meeting_preps").select("used_at").eq("id", saved.prep.id).single()).data!.used_at).not.toBeNull();
    await adminClient().from("meeting_preps").delete().eq("id", second.ok ? second.prep.id : "");
    await adminClient().from("meetings").update({ status: "done", end_status: "done", ended_at: new Date().toISOString() }).eq("id", res.meetingId);
    expect(await startMeeting(admin.db, as(admin), orgId, "started", { prepId: saved.prep.id })).toMatchObject({ ok: false, error: "prep_gone" });
  });

  describe("a Företag (groups on)", () => {
    let vd: TestUser;
    let co: TestUser;
    let unplaced: TestUser;
    let companyId: string;
    beforeAll(async () => {
      [vd, co, unplaced] = await Promise.all([createTestUser("mp-vd"), createTestUser("mp-co"), createTestUser("mp-ny")]);
      const { data, error } = await adminClient().rpc("create_foretag", { p_user: vd.id, p_name: `Ramlösa Bygg ${Date.now().toString(36)}`, p_root_name: "Ledning", p_person_name: "Vera Dahl" });
      expect(error).toBeNull();
      companyId = data as string;
      await adminClient().from("orgs").update({ groups_enabled: true }).eq("id", companyId);
      // A second admin (two starters at once), and a member placed in no group.
      expect((await adminClient().from("org_members").insert([{ org_id: companyId, user_id: co.id, role: "admin" }, { org_id: companyId, user_id: unplaced.id, role: "member" }])).error).toBeNull();
    });
    afterEach(async () => {
      await adminClient().from("meetings").update({ status: "done", end_status: "done", ended_at: new Date().toISOString() }).eq("org_id", companyId).eq("status", "live");
    });

    it("prepares too (no förening/företag difference): its start begins from the agenda", async () => {
      const today = day(0);
      const saved = await store.savePrep(vd.db, companyId, `date:${today}`, { items: ITEMS as never, created: created(today) });
      expect(saved.ok).toBe(true);
      if (!saved.ok) return;
      const res = await startMeeting(vd.db, as(vd), companyId, "started", { prepId: saved.prep.id, groupId: null });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      const { data: meeting } = await adminClient().from("meetings").select("agenda_outline").eq("id", res.meetingId).single();
      expect((meeting!.agenda_outline as { label: string }[]).map((o) => o.label)).toEqual(ITEMS.map((i) => i.label));
    });

    it("two starts from one agenda at once: exactly one gets it; the other is undone, nothing left live", async () => {
      const date = day(0);
      // The day's agenda again (the first test's was used, which freed the day).
      const saved = await store.savePrep(vd.db, companyId, `date:${date}`, { items: ITEMS as never, created: created(date) });
      expect(saved.ok).toBe(true);
      if (!saved.ok) return;
      const [a, b] = await Promise.all([
        startMeeting(vd.db, as(vd), companyId, "started", { prepId: saved.prep.id, groupId: null }),
        startMeeting(co.db, as(co), companyId, "started", { prepId: saved.prep.id, groupId: null }),
      ]);
      expect([a, b].filter((r) => r.ok)).toHaveLength(1);
      expect([a, b].filter((r) => !r.ok)).toEqual([expect.objectContaining({ error: "prep_gone" })]);
      const winner = (a.ok ? a : b) as Extract<typeof a, { ok: true }>;
      const { data: prep } = await adminClient().from("meeting_preps").select("used_meeting_id").eq("id", saved.prep.id).single();
      expect(prep!.used_meeting_id).toBe(winner.meetingId);
      const { data: live } = await adminClient().from("meetings").select("id").eq("org_id", companyId).eq("status", "live");
      expect((live ?? []).map((m) => m.id)).toEqual([winner.meetingId]);
    });

    it("a narrower start (a group's meeting) runs on its template; the whole-org agenda stays unused", async () => {
      const { data: root } = await adminClient().from("groups").select("id").eq("org_id", companyId).limit(1).single();
      const today = day(0);
      const saved = await store.savePrep(vd.db, companyId, `date:${today}`, { items: ITEMS as never, created: created(today) });
      expect(saved.ok).toBe(true);
      if (!saved.ok) return;
      const res = await startMeeting(vd.db, as(vd), companyId, "started", { prepId: saved.prep.id, groupId: root!.id as string });
      expect(res.ok).toBe(true);
      const { data: prep } = await adminClient().from("meeting_preps").select("used_at").eq("id", saved.prep.id).single();
      expect(prep!.used_at).toBeNull();
      await adminClient().from("meeting_preps").delete().eq("id", saved.prep.id);
    });

    it("another meeting's agenda (another day, another event) is refused at the start", async () => {
      const saved = await store.savePrep(vd.db, companyId, `date:${day(3)}`, { items: ITEMS as never, created: created(day(3)) });
      expect(saved.ok).toBe(true);
      if (!saved.ok) return;
      expect(await startMeeting(vd.db, as(vd), companyId, "started", { prepId: saved.prep.id, groupId: null })).toMatchObject({ ok: false, error: "prep_other_meeting" });
    });

    it("an unplaced member: no carried tasks they can't see, and a clear refusal on an agenda they can't see", async () => {
      // A whole-company meeting with an open task: the admin may see it, the unplaced member may not.
      const { data: m } = await adminClient()
        .from("meetings")
        .insert({ org_id: companyId, started_by: vd.id, doc_id: null, notes_tab_id: null, status: "done", started_at: new Date(Date.now() - 2 * 86_400_000).toISOString(), ended_at: new Date(Date.now() - 2 * 86_400_000 + 3_600_000).toISOString() })
        .select("id")
        .single();
      expect((await adminClient().from("note_items").insert({ meeting_id: m!.id, id: "n1", section: "action", kind: "task", text: "Skicka offerten", position: 1 })).error).toBeNull();
      const { VECKOMOTE } = await import("@/lib/formats/standard");
      // Seen from a day ago: the meetings the tests above started today are later, so this one is "last".
      const opts = { tree: true, company: true, groupId: null, private: false, profile: VECKOMOTE, now: new Date(Date.now() - 86_400_000) };
      const seen = await store.carriedPreview(companyId, day(1), { ...opts, viewer: { id: vd.id, db: vd.db } });
      expect(seen.lines.map((l) => l.text)).toContain("Skicka offerten");
      const hidden = await store.carriedPreview(companyId, day(1), { ...opts, viewer: { id: unplaced.id, db: unplaced.db } });
      expect(hidden.lines).toEqual([]);

      // The admin's whole-company agenda for a day: the unplaced member can't see it, so saving
      // that day is a plain refusal ("hidden"), never a retry loop.
      const slot = `date:${day(5)}`;
      expect((await store.savePrep(vd.db, companyId, slot, { items: ITEMS as never, created: created(day(5)) })).ok).toBe(true);
      expect(await store.savePrep(unplaced.db, companyId, slot, { items: [] as never, created: created(day(5)) })).toEqual({ ok: false, error: "hidden" });
    });
  });
});
