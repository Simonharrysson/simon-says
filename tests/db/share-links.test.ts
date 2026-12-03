import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { adminClient, anonClient, createTestUser, hasLocalSupabase, seedMeeting, type TestUser } from "@/test/local-supabase";

// 0094: a meeting's read-only share link against the real schema. The table is server-only (anon
// and members can't read or write it); creating, copying and revoking go through the route as the
// signed-in user (RLS decides who sees the meeting, then the protocol's edit rule); the public read
// shows the protocol only, and a revoked token stays dead. Fictional data.

const current = vi.hoisted(() => ({ db: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => current.db }));
vi.mock("@/lib/supabase/admin", async () => ({ supabaseAdmin: (await import("@/test/local-supabase")).adminClient }));
vi.mock("@/lib/env", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/env")>();
  const { testEnv } = await import("@/test/env");
  const env = mod.parseEnv({ ...testEnv, APP_URL: "https://app.test" });
  return { ...mod, getEnv: () => env };
});

const { createOrg, joinOrg } = await import("@/lib/db/orgs");
const { POST, DELETE } = await import("@/app/api/meetings/[id]/share-link/route");
const { loadSharedMeeting, mayLookUp, LOOKUPS_PER_MINUTE } = await import("@/lib/share/public");
const { hashShareToken } = await import("@/lib/share/token");

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

async function call(method: "POST" | "DELETE", user: TestUser | null, meetingId: string) {
  current.db = user?.db ?? anonClient();
  const req = new NextRequest(`https://app.test/api/meetings/${meetingId}/share-link`, { method });
  const res = await (method === "POST" ? POST : DELETE)(req, { params: Promise.resolve({ id: meetingId }) });
  return { status: res.status, body: (await res.json()) as { url?: string | null; error?: string } };
}

const tokenOf = (url: string) => url.replace("https://app.test/p/", "");

describe.skipIf(!hasLocalSupabase)("read-only share link (0094)", () => {
  let admin: TestUser;
  let member: TestUser;
  let otherAdmin: TestUser;
  let orgId: string;
  let meetingId: string;
  let privateMeetingId: string;

  beforeAll(async () => {
    [admin, member, otherAdmin] = await Promise.all([createTestUser("shadmin"), createTestUser("shmember"), createTestUser("shother")]);
    const r = await createOrg(admin.db, "Delningsklubben");
    const o = await createOrg(otherAdmin.db, "Grannföreningen");
    if (!r.ok || !o.ok) throw new Error("org setup failed");
    orgId = r.id;
    const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
    expect(await joinOrg(member.db, data!.invite_code as string)).toBe(orgId);
    ({ meetingId } = await seedMeeting(orgId, admin.id));
    const db = adminClient();
    must("title", await db.from("meetings").update({ title: "Styrelsemöte december" }).eq("id", meetingId));
    must(
      "items",
      await db.from("note_items").insert([
        { meeting_id: meetingId, id: "sh1", section: "decision", text: "Budgeten antogs", position: 1 },
        { meeting_id: meetingId, id: "sh2", section: "action", text: "Boka lokalen", owner: "Anna Berg", position: 2 },
        { meeting_id: meetingId, id: "sh3", section: "attendees", text: "Närvarande: Anna Berg, Erik Lund", position: 0 },
      ]),
    );
    // A meeting kept to its starter (private): the plain member can't see it at all.
    ({ meetingId: privateMeetingId } = await seedMeeting(orgId, admin.id));
    must("private", await db.from("meetings").update({ private: true }).eq("id", privateMeetingId));
  });

  it("the table is server-only: anon and members can neither read nor write it", async () => {
    const res = await call("POST", admin, meetingId);
    expect(res.status).toBe(200);
    for (const db of [anonClient(), member.db, admin.db]) {
      const read = await db.from("meeting_share_links").select("*");
      expect(read.error !== null || (read.data ?? []).length === 0).toBe(true);
      const write = await db.from("meeting_share_links").insert({ meeting_id: meetingId, token_hash: "0".repeat(64) });
      expect(write.error).not.toBeNull();
      const revoke = await db.from("meeting_share_links").update({ revoked_at: new Date().toISOString() }).eq("meeting_id", meetingId).select("id");
      expect(revoke.error !== null || (revoke.data ?? []).length === 0).toBe(true);
    }
    // Only the hash and an encrypted copy are stored, never the token.
    const token = tokenOf(res.body.url!);
    const rows = must("rows", await adminClient().from("meeting_share_links").select("token_hash, token_enc").eq("meeting_id", meetingId).is("revoked_at", null)) as { token_hash: string; token_enc: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(hashShareToken(token));
    expect(rows[0].token_enc).toMatch(/^v1:/);
    expect(JSON.stringify(rows[0])).not.toContain(token);
  });

  it("a member creates the link; pressing again copies the same one", async () => {
    const a = await call("POST", member, meetingId);
    const b = await call("POST", member, meetingId);
    expect(a.status).toBe(200);
    expect(a.body.url).toMatch(/^https:\/\/app\.test\/p\/[A-Za-z0-9_-]{43}$/);
    expect(b.body.url).toBe(a.body.url);
  });

  it("another org's admin, someone signed out, and a member who can't see the meeting get 404 and change nothing", async () => {
    const before = must("before", await adminClient().from("meeting_share_links").select("id, revoked_at").eq("meeting_id", meetingId));
    expect((await call("POST", otherAdmin, meetingId)).status).toBe(404);
    expect((await call("DELETE", otherAdmin, meetingId)).status).toBe(404);
    expect((await call("POST", null, meetingId)).status).toBe(401);
    expect((await call("DELETE", null, meetingId)).status).toBe(401);
    const after = must("after", await adminClient().from("meeting_share_links").select("id, revoked_at").eq("meeting_id", meetingId));
    expect(after).toEqual(before);
    // The link still works.
    const live = await call("POST", admin, meetingId);
    expect(await loadSharedMeeting(tokenOf(live.body.url!))).not.toBeNull();

    // Kept to its starter: the member doesn't see it, so can't share it; the starter can.
    expect((await member.db.from("meetings").select("id").eq("id", privateMeetingId).maybeSingle()).data).toBeNull();
    expect((await call("POST", member, privateMeetingId)).status).toBe(404);
    expect(must("none", await adminClient().from("meeting_share_links").select("id").eq("meeting_id", privateMeetingId))).toEqual([]);
    expect((await call("POST", admin, privateMeetingId)).status).toBe(200);
  });

  it("the public read: the protocol only, the meeting's own title, no ids", async () => {
    const { body } = await call("POST", member, meetingId);
    const shared = await loadSharedMeeting(tokenOf(body.url!));
    expect(shared).not.toBeNull();
    expect(shared!.title).toBe("Styrelsemöte december");
    expect(shared!.doc.attendees).toEqual(["Anna Berg, Erik Lund"]);
    const lines = [...shared!.doc.groups.flatMap((g) => g.lines), ...(shared!.doc.tasks?.lines ?? [])].map((l) => l.text);
    expect(lines).toEqual(expect.arrayContaining(["Budgeten antogs", "Boka lokalen"]));
    const json = JSON.stringify(shared);
    for (const id of [meetingId, orgId, admin.id, member.id]) expect(json).not.toContain(id);
    expect(json).not.toContain("@test.local");
    expect(json).not.toMatch(/"sh\d"/);
  });

  it("Sluta dela works at once; a new link is a new token and the old one stays dead", async () => {
    const first = tokenOf((await call("POST", member, meetingId)).body.url!);
    expect(await loadSharedMeeting(first)).not.toBeNull();
    const off = await call("DELETE", member, meetingId);
    expect(off).toEqual({ status: 200, body: { url: null } });
    expect(await loadSharedMeeting(first)).toBeNull();
    // The revoked row forgets its token.
    const dead = must("dead", await adminClient().from("meeting_share_links").select("token_enc, revoked_at, revoked_by").eq("token_hash", hashShareToken(first)).single()) as {
      token_enc: string | null;
      revoked_at: string | null;
      revoked_by: string | null;
    };
    expect(dead).toMatchObject({ token_enc: null, revoked_by: member.id });
    expect(dead.revoked_at).not.toBeNull();

    const second = tokenOf((await call("POST", admin, meetingId)).body.url!);
    expect(second).not.toBe(first);
    expect(await loadSharedMeeting(second)).not.toBeNull();
    expect(await loadSharedMeeting(first)).toBeNull();
  });

  it("unknown, malformed, expired, and a deleted meeting: all null", async () => {
    expect(await loadSharedMeeting("A".repeat(43))).toBeNull();
    expect(await loadSharedMeeting("not-a-token")).toBeNull();
    const token = tokenOf((await call("POST", admin, meetingId)).body.url!);
    must("expire", await adminClient().from("meeting_share_links").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("token_hash", hashShareToken(token)));
    expect(await loadSharedMeeting(token)).toBeNull();
    // An expired link is replaced on the next press.
    const fresh = tokenOf((await call("POST", admin, meetingId)).body.url!);
    expect(fresh).not.toBe(token);
    expect(await loadSharedMeeting(fresh)).not.toBeNull();

    const { meetingId: gone } = await seedMeeting(orgId, admin.id);
    const t = tokenOf((await call("POST", admin, gone)).body.url!);
    expect(await loadSharedMeeting(t)).not.toBeNull();
    must("delete", await adminClient().from("meetings").delete().eq("id", gone));
    expect(await loadSharedMeeting(t)).toBeNull();
  });

  it("lookups are rate limited per IP", async () => {
    const ip = `203.0.113.7-${Date.now()}`;
    // At most two one-minute windows are touched, so within 2 × limit + 1 lookups one is refused.
    let refusedAt = -1;
    for (let i = 0; i < 2 * LOOKUPS_PER_MINUTE + 1 && refusedAt < 0; i++) if (!(await mayLookUp(ip))) refusedAt = i;
    expect(refusedAt).toBeGreaterThanOrEqual(LOOKUPS_PER_MINUTE);
    expect(await mayLookUp(`${ip}-other`)).toBe(true);
  });
});
