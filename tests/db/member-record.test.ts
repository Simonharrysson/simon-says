import { NextRequest } from "next/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { testEnv } from "@/test/env";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";

// A member records a förening meeting against the real database (the old "Skriv inte i
// protokollet" flag is still sent by stale pages and ignored: since PR D no new meeting gets a
// Google Doc): any member who may see a förening meeting starts it, and the meeting follows the audience
// rules every meeting follows (0054/0072). A Privat möte stays its starter's and the admins'; a
// member outside it can neither see, continue nor start over it. Every Google entry point is
// counted and refuses, so "no Doc" means no Google call at all. Fictional data.

const g = vi.hoisted(() => ({ calls: [] as string[] }));
const current = vi.hoisted(() => ({ db: null as import("@supabase/supabase-js").SupabaseClient | null }));

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => current.db }));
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
vi.mock("@/lib/google/drive-account", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/google/drive-account")>();
  const { GoogleAuthLostError } = await import("@/lib/google/client");
  const refuse = (name: string) => async (..._a: unknown[]) => {
    g.calls.push(name);
    throw new GoogleAuthLostError("test", "no Google in this test");
  };
  return { ...mod, creationAuth: refuse("creationAuth"), docAuth: refuse("docAuth") };
});
vi.mock("@/lib/docs/create", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/docs/create")>();
  const refuse = (name: string) => async () => {
    g.calls.push(name);
    throw new Error(`${name}: no Google in this test`);
  };
  return { ...mod, createMeetingDoc: refuse("createMeetingDoc"), createFormatDoc: refuse("createFormatDoc"), addTranscriptTab: refuse("addTranscriptTab"), trashDoc: refuse("trashDoc") };
});

describe.skipIf(!hasLocalSupabase)("Skriv inte i protokollet: a member records a förening meeting (docMode none)", () => {
  let admin: TestUser;
  let member: TestUser;
  let other: TestUser;
  let outsider: TestUser;
  let orgId: string;
  let startMeeting: typeof import("@/lib/meetings/start").startMeeting;
  let resume: typeof import("@/app/api/meetings/[id]/resume/route").POST;

  const as = (u: TestUser) => ({ id: u.id, email: u.email });
  const seen = async (u: TestUser, meetingId: string) => ((await u.db.from("meetings").select("id").eq("id", meetingId)).data ?? []).length;
  const notesSeen = async (u: TestUser, meetingId: string) => ((await u.db.from("note_items").select("id").eq("meeting_id", meetingId)).data ?? []).length;
  const end = async (meetingId: string) => {
    const { error } = await adminClient().from("meetings").update({ status: "done", end_status: "done", ended_at: new Date().toISOString() }).eq("id", meetingId);
    if (error) throw new Error(`end: ${error.message}`);
  };

  beforeAll(async () => {
    Object.assign(process.env, testEnv, {
      SUPABASE_URL: process.env.LOCAL_SUPABASE_API_URL,
      SUPABASE_ANON_KEY: process.env.LOCAL_SUPABASE_ANON_KEY,
      SUPABASE_SERVICE_ROLE_KEY: process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY,
    });
    ({ startMeeting } = await import("@/lib/meetings/start"));
    ({ POST: resume } = await import("@/app/api/meetings/[id]/resume/route"));
    const { createOrg, joinOrg } = await import("@/lib/db/orgs");
    [admin, member, other, outsider] = await Promise.all([createTestUser("mr-ordf"), createTestUser("mr-medlem"), createTestUser("mr-kassor"), createTestUser("mr-ute")]);
    const r = await createOrg(admin.db, "LiU AIS (test)");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
    const { data } = await adminClient().from("orgs").select("invite_code, doc_mode, kind").eq("id", orgId).single();
    // A förening that writes Google Docs: the switch is per meeting, not the org's mode.
    expect(data).toMatchObject({ doc_mode: "drive", kind: "forening" });
    expect(await joinOrg(member.db, data!.invite_code as string)).toBe(orgId);
    expect(await joinOrg(other.db, data!.invite_code as string)).toBe(orgId);
    const { data: roles } = await adminClient().from("org_members").select("user_id, role").eq("org_id", orgId);
    expect(roles?.find((x) => x.user_id === member.id)?.role).toBe("member");
  });

  afterEach(async () => {
    await adminClient().from("orgs").update({ groups_enabled: false }).eq("id", orgId);
  });

  it("a member (not an admin) starts a visible meeting with no Google call; the förening sees its notes, an outsider never", async () => {
    g.calls = [];
    const res = await startMeeting(member.db, as(member), orgId, "started", { docMode: "none", agendaDocId: "1AbCdEfGhIjKlMnOpQrStUvWxYz", formatKind: "veckomote" });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    expect(res.docUrl).toBe("");
    expect(g.calls).toEqual([]);
    const { data: row } = await adminClient().from("meetings").select("doc_id, notes_tab_id, started_by, status, private, agenda_doc, layout").eq("id", res.meetingId).single();
    // PR D: the template (Veckomöte) shapes the Simon Says document; the agenda Doc is dropped.
    expect(row).toEqual({ doc_id: null, notes_tab_id: null, started_by: member.id, status: "live", private: false, agenda_doc: false, layout: "format" });
    const { data: events } = await adminClient().from("meeting_events").select("detail").eq("meeting_id", res.meetingId).eq("kind", "started");
    expect(events?.[0]?.detail).toMatchObject({ by: member.id });
    expect(events?.[0]?.detail).not.toHaveProperty("docMode");
    // Nothing was shared: there is no Doc.
    expect(((await adminClient().from("meeting_doc_shares").select("user_id").eq("meeting_id", res.meetingId)).data ?? []).length).toBe(0);

    await adminClient().from("note_items").insert({ meeting_id: res.meetingId, id: "n1", section: "decision", text: "Hackathonet blir i februari" });
    for (const u of [member, admin, other]) {
      expect(await seen(u, res.meetingId)).toBe(1);
      expect(await notesSeen(u, res.meetingId)).toBe(1);
    }
    expect(await seen(outsider, res.meetingId)).toBe(0);
    expect(await notesSeen(outsider, res.meetingId)).toBe(0);
    await end(res.meetingId);
  });

  it("with the tree on, a Privat möte a member starts is theirs and the admins'; another member can't see, continue or start over it", async () => {
    await adminClient().from("orgs").update({ groups_enabled: true }).eq("id", orgId);
    g.calls = [];
    const res = await startMeeting(member.db, as(member), orgId, "started", { docMode: "none", private: true, groupId: null });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    expect(g.calls).toEqual([]);
    expect((await adminClient().from("meetings").select("private, doc_id").eq("id", res.meetingId).single()).data).toEqual({ private: true, doc_id: null });
    await adminClient().from("note_items").insert({ meeting_id: res.meetingId, id: "n1", section: "decision", text: "Budgeten för våren" });

    expect(await seen(member, res.meetingId)).toBe(1);
    expect(await seen(admin, res.meetingId)).toBe(1);
    expect(await notesSeen(admin, res.meetingId)).toBe(1);
    expect(await seen(other, res.meetingId)).toBe(0);
    expect(await notesSeen(other, res.meetingId)).toBe(0);

    // Continue it ("Fortsätt mötet"): not found for someone who can't see it.
    current.db = other.db;
    const r = await resume(new NextRequest(`https://x.test/api/meetings/${res.meetingId}/resume`, { method: "POST" }), { params: Promise.resolve({ id: res.meetingId }) });
    expect(r.status).toBe(404);

    // Start over it: refused with the förening's plain "a meeting is running" (never who, never what).
    const second = await startMeeting(other.db, as(other), orgId, "started", { docMode: "none" });
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second).toMatchObject({ error: "already_live", status: 409 });
    const live = (await adminClient().from("meetings").select("id").eq("org_id", orgId).in("status", ["live", "ending"])).data ?? [];
    expect(live.map((x) => x.id)).toEqual([res.meetingId]);
    await end(res.meetingId);
  });

  it("without the switch the start is the same since PR D: no Google call, no Doc (no new meeting gets one)", async () => {
    g.calls = [];
    const res = await startMeeting(member.db, as(member), orgId, "started", {});
    expect(res.ok, JSON.stringify(res)).toBe(true);
    if (!res.ok) return;
    expect(g.calls).toEqual([]);
    expect((await adminClient().from("meetings").select("doc_id").eq("id", res.meetingId).single()).data).toEqual({ doc_id: null });
    await end(res.meetingId);
  });

  it("someone outside the förening can't start its meetings, with or without the switch", async () => {
    g.calls = [];
    const res = await startMeeting(outsider.db, as(outsider), orgId, "started", { docMode: "none" });
    expect(res).toMatchObject({ ok: false });
    expect(g.calls).toEqual([]);
  });
});
