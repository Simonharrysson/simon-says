import { describe, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonClient, createTestUser, hasLocalSupabase, seedMeeting, type TestUser } from "@/test/local-supabase";
import { createOrg } from "@/lib/db/orgs";

// Live signals (0099_realtime.sql): the secret topics reach only viewers whose own read passed,
// the live topic only with transcript access, they rotate when access may shrink, and the signal
// triggers never block a write. Every name here is fictional.

const current = vi.hoisted(() => ({ db: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => current.db }));
vi.mock("@/lib/supabase/admin", async () => ({ supabaseAdmin: (await import("@/test/local-supabase")).adminClient }));
vi.mock("@/lib/env", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/env")>();
  const { testEnv } = await import("@/test/env");
  const base = mod.parseEnv({ ...testEnv });
  return { ...mod, getEnv: () => base };
});

const { GET: documentRoute } = await import("@/app/api/meetings/[id]/document/route");
const { GET: speakersRoute } = await import("@/app/api/meetings/[id]/speakers/route");
const { GET: correctionsRoute } = await import("@/app/api/meetings/[id]/corrections/route");

type Signals = { url: string; key: string; doc: string; live?: string } | null | undefined;
const TOPIC = /^[dl][0-9a-f]{48}$/; // 192 random bits

type Route = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
async function call(route: Route, user: TestUser | null, meetingId: string, path: string) {
  current.db = user ? user.db : anonClient();
  const res = await route(new NextRequest(`https://x.test/api/meetings/${meetingId}/${path}`), { params: Promise.resolve({ id: meetingId }) });
  const body = (await res.json()) as { signals?: Signals; corrections?: unknown[] };
  return { status: res.status, body };
}
const doc = (u: TestUser | null, m: string) => call(documentRoute, u, m, "document");
const speakers = (u: TestUser | null, m: string) => call(speakersRoute, u, m, "speakers");

describe.skipIf(!hasLocalSupabase)("realtime signal topics", () => {
  let starter: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let orgId: string;
  let meetingId: string;

  beforeAll(async () => {
    [starter, member, outsider] = await Promise.all([createTestUser("rt-start"), createTestUser("rt-mem"), createTestUser("rt-out")]);
    const r = await createOrg(starter.db, "Signalföreningen");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
    const { error } = await adminClient().from("org_members").insert({ org_id: orgId, user_id: member.id, role: "member" });
    if (error) throw error;
    ({ meetingId } = await seedMeeting(orgId, starter.id, "live"));
  });

  const topicsRow = async () =>
    (await adminClient().from("meeting_signal_topics").select("doc_topic, live_topic").eq("meeting_id", meetingId).maybeSingle()).data as {
      doc_topic: string;
      live_topic: string;
    } | null;

  it("a member's document read carries the doc topic (random, 192 bits), never the live one", async () => {
    const r = await doc(member, meetingId);
    expect(r.status).toBe(200);
    expect(r.body.signals?.doc).toMatch(TOPIC);
    expect(r.body.signals?.live).toBeUndefined();
    expect(r.body.signals?.key).toBe("anon");
    // Stable between reads until rotated.
    expect((await doc(starter, meetingId)).body.signals?.doc).toBe(r.body.signals?.doc);
  });

  it("an outsider or a signed-out caller gets no topic", async () => {
    for (const u of [outsider, null]) {
      const d = await doc(u, meetingId);
      expect(d.status).not.toBe(200);
      expect(d.body.signals).toBeUndefined();
      const s = await speakers(u, meetingId);
      expect(s.status).not.toBe(200);
      expect(s.body.signals).toBeUndefined();
    }
  });

  it("nobody but the service role reads the topics table", async () => {
    for (const db of [member.db, starter.db, anonClient()]) {
      const { data, error } = await db.from("meeting_signal_topics").select("*").limit(5);
      expect(Boolean(error) || (data ?? []).length === 0, error?.message).toBe(true);
      expect((await db.rpc("meeting_signal_topics_ensure", { p_meeting_id: meetingId, p_user: member.id, p_live: true })).error).not.toBeNull();
    }
  });

  it("the live topic only with transcript access; corrections follow the same rule", async () => {
    await adminClient().from("orgs").update({ share_transcript: true }).eq("id", orgId);
    const shared = await speakers(member, meetingId);
    expect(shared.status).toBe(200);
    expect(shared.body.signals?.live).toMatch(TOPIC);

    await adminClient().from("orgs").update({ share_transcript: false }).eq("id", orgId);
    const hidden = await speakers(member, meetingId);
    expect(hidden.status).toBe(200);
    expect(hidden.body.signals ?? null).toBeNull();
    const corr = await call(correctionsRoute, member, meetingId, "corrections");
    expect(corr.status).toBe(200);
    expect(corr.body.corrections).toEqual([]);
    // The starter is in the room: always.
    expect((await speakers(starter, meetingId)).body.signals?.live).toMatch(TOPIC);
    await adminClient().from("orgs").update({ share_transcript: true }).eq("id", orgId);
  });

  it("rotates when the transcript setting changes or a member is removed", async () => {
    await doc(starter, meetingId);
    const before = await topicsRow();
    expect(before).not.toBeNull();
    await adminClient().from("orgs").update({ share_transcript: false }).eq("id", orgId);
    expect(await topicsRow()).toBeNull();
    await adminClient().from("orgs").update({ share_transcript: true }).eq("id", orgId);

    const fresh = (await doc(starter, meetingId)).body.signals!;
    expect(fresh.doc).not.toBe(before!.doc_topic);
    expect((await speakers(starter, meetingId)).body.signals!.live).not.toBe(before!.live_topic);

    // The member is removed: their old topic dies, and they get no new one.
    const { error } = await adminClient().from("org_members").delete().eq("org_id", orgId).eq("user_id", member.id);
    expect(error).toBeNull();
    expect(await topicsRow()).toBeNull();
    const gone = await doc(member, meetingId);
    expect(gone.status).toBe(404);
    expect(gone.body.signals).toBeUndefined();
    const next = (await doc(starter, meetingId)).body.signals!;
    expect(next.doc).not.toBe(fresh.doc);
  });

  const ensure = async (userId: string, live: boolean) => {
    const { data, error } = await adminClient().rpc("meeting_signal_topics_ensure", { p_meeting_id: meetingId, p_user: userId, p_live: live });
    expect(error).toBeNull();
    return ((data ?? []) as { doc_topic: string; live_topic: string | null }[])[0] ?? null;
  };

  it("the database re-checks access when handing out topics (a revoke during the read gives nothing)", async () => {
    // The app's read passed for the outsider? Never mind: the statement itself says no.
    expect(await ensure(outsider.id, true)).toBeNull();
    // A member's access is revoked after their read passed, before the topics are fetched.
    const { error } = await adminClient().from("org_members").upsert({ org_id: orgId, user_id: member.id, role: "member" });
    expect(error).toBeNull();
    expect((await ensure(member.id, false))?.doc_topic).toMatch(TOPIC);
    await adminClient().from("org_members").delete().eq("org_id", orgId).eq("user_id", member.id);
    expect(await ensure(member.id, false)).toBeNull();
    // The live topic by the transcript rule, in the same statement.
    await adminClient().from("orgs").update({ share_transcript: false }).eq("id", orgId);
    expect((await ensure(starter.id, true))?.live_topic).toMatch(TOPIC);
    await adminClient().from("org_members").upsert({ org_id: orgId, user_id: member.id, role: "member" });
    const noLive = await ensure(member.id, true);
    expect(noLive?.doc_topic).toMatch(TOPIC);
    expect(noLive?.live_topic ?? null).toBeNull();
    await adminClient().from("orgs").update({ share_transcript: true }).eq("id", orgId);
  });

  it("a no-op update does not rotate", async () => {
    await doc(starter, meetingId);
    const before = await topicsRow();
    expect(before).not.toBeNull();
    await adminClient().from("org_members").update({ role: "member" }).eq("org_id", orgId).eq("user_id", member.id);
    await adminClient().from("orgs").update({ share_transcript: true }).eq("id", orgId);
    await adminClient().from("people").update({ group_id: null }).eq("org_id", orgId);
    expect(await topicsRow()).toEqual(before);
    // A real change does.
    await adminClient().from("org_members").update({ role: "admin" }).eq("org_id", orgId).eq("user_id", member.id);
    expect(await topicsRow()).toBeNull();
  });

  it("writes still succeed with topics in place (a signal never blocks a write)", async () => {
    await doc(starter, meetingId);
    expect(await topicsRow()).not.toBeNull();
    const admin = adminClient();
    const id = `rt-${Date.now()}`;
    expect((await admin.from("note_items").insert({ meeting_id: meetingId, id, section: "decision", text: "Signal" })).error).toBeNull();
    expect((await admin.from("note_items").update({ text: "Signal 2" }).eq("id", id)).error).toBeNull();
    expect((await admin.from("note_items").delete().eq("id", id)).error).toBeNull();
    expect((await admin.from("meetings").update({ title: "Ny titel" }).eq("id", meetingId)).error).toBeNull();
    expect((await admin.from("speaker_map").update({ display_name: "Talare 2" }).eq("meeting_id", meetingId)).error).toBeNull();
  });
});
