import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { adminClient, anonClient, createTestUser, hasLocalSupabase, seedMeeting, type TestUser } from "@/test/local-supabase";

// 0092: a meeting's read-only share link against the real schema. The table is server-only (anon
// and members can't read or write it); creating, copying and revoking go through the route as the
// signed-in user (RLS decides who sees the meeting, then the protocol's edit rule; a private or
// group meeting is linked only by its starter or an admin); the public read shows the protocol
// only; a revoked token stays dead; leaving or being removed revokes your links. Fictional data.

const current = vi.hoisted(() => ({ db: null as SupabaseClient | null }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => current.db }));
vi.mock("@/lib/supabase/admin", async () => ({ supabaseAdmin: (await import("@/test/local-supabase")).adminClient }));
vi.mock("@/lib/env", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/env")>();
  const { testEnv } = await import("@/test/env");
  const env = mod.parseEnv({ ...testEnv, APP_URL: "https://app.test" });
  return { ...mod, getEnv: () => env };
});

const { createOrg, joinOrg, removeMember, leaveOrg } = await import("@/lib/db/orgs");
const { POST, DELETE } = await import("@/app/api/meetings/[id]/share-link/route");
const { loadSharedMeeting } = await import("@/lib/share/public");
const { shareLinkState } = await import("@/lib/share/links");
const { mayLookUp, LOOKUPS_PER_MINUTE } = await import("@/lib/share/rate");
const { sealToken } = await import("@/lib/share/seal");
const { hashShareToken } = await import("@/lib/share/token");

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

type Body = { shared?: boolean; url?: string | null; canCreate?: boolean; error?: string };

async function call(method: "POST" | "DELETE", user: TestUser | null, meetingId: string, origin: string | null = "https://app.test") {
  current.db = user?.db ?? anonClient();
  const req = new NextRequest(`https://app.test/api/meetings/${meetingId}/share-link`, { method, headers: origin ? { origin } : {} });
  const res = await (method === "POST" ? POST : DELETE)(req, { params: Promise.resolve({ id: meetingId }) });
  return { status: res.status, body: (await res.json()) as Body };
}

const tokenOf = (url: string) => url.replace("https://app.test/p/", "");
const create = async (user: TestUser, meetingId: string) => {
  const r = await call("POST", user, meetingId);
  expect(r.status).toBe(200);
  return tokenOf(r.body.url!);
};
const links = async (meetingId: string) =>
  must("links", await adminClient().from("meeting_share_links").select("id, revoked_at").eq("meeting_id", meetingId).order("created_at")) as { id: string; revoked_at: string | null }[];

describe.skipIf(!hasLocalSupabase)("read-only share link (0092)", () => {
  let admin: TestUser;
  let member: TestUser;
  let otherAdmin: TestUser;
  let orgId: string;
  let inviteCode: string;
  let meetingId: string;

  beforeAll(async () => {
    [admin, member, otherAdmin] = await Promise.all([createTestUser("shadmin"), createTestUser("shmember"), createTestUser("shother")]);
    const r = await createOrg(admin.db, "Delningsklubben");
    const o = await createOrg(otherAdmin.db, "Grannföreningen");
    if (!r.ok || !o.ok) throw new Error("org setup failed");
    orgId = r.id;
    const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
    inviteCode = data!.invite_code as string;
    expect(await joinOrg(member.db, inviteCode)).toBe(orgId);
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
  });

  it("the table is server-only: anon and members can neither read nor write it", async () => {
    const token = await create(admin, meetingId);
    for (const db of [anonClient(), member.db, admin.db]) {
      const read = await db.from("meeting_share_links").select("*");
      expect(read.error !== null || (read.data ?? []).length === 0).toBe(true);
      const write = await db.from("meeting_share_links").insert({ meeting_id: meetingId, token_hash: "0".repeat(64) });
      expect(write.error).not.toBeNull();
      const revoke = await db.from("meeting_share_links").update({ revoked_at: new Date().toISOString() }).eq("meeting_id", meetingId).select("id");
      expect(revoke.error !== null || (revoke.data ?? []).length === 0).toBe(true);
    }
    // Only the hash and a sealed copy are stored, never the token.
    const rows = must("rows", await adminClient().from("meeting_share_links").select("token_hash, token_enc").eq("meeting_id", meetingId).is("revoked_at", null)) as { token_hash: string; token_enc: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(hashShareToken(token));
    expect(rows[0].token_enc).toMatch(/^v1:/);
    expect(JSON.stringify(rows[0])).not.toContain(token);
  });

  it("a member creates the link; pressing again copies the same one", async () => {
    const a = await call("POST", member, meetingId);
    const b = await call("POST", member, meetingId);
    expect(a).toMatchObject({ status: 200, body: { shared: true, canCreate: true } });
    expect(a.body.url).toMatch(/^https:\/\/app\.test\/p\/[A-Za-z0-9_-]{43}$/);
    expect(b.body.url).toBe(a.body.url);
  });

  it("only from the app's own pages: another or no Origin is 403 and changes nothing", async () => {
    const before = await links(meetingId);
    expect((await call("POST", member, meetingId, "https://evil.test")).status).toBe(403);
    expect((await call("DELETE", member, meetingId, "https://evil.test")).status).toBe(403);
    expect((await call("DELETE", member, meetingId, null)).status).toBe(403);
    expect(await links(meetingId)).toEqual(before);
  });

  it("another org's admin and someone signed out get 404/401 and change nothing", async () => {
    const before = await links(meetingId);
    expect((await call("POST", otherAdmin, meetingId)).status).toBe(404);
    expect((await call("DELETE", otherAdmin, meetingId)).status).toBe(404);
    expect((await call("POST", null, meetingId)).status).toBe(401);
    expect((await call("DELETE", null, meetingId)).status).toBe(401);
    expect(await links(meetingId)).toEqual(before);
    const live = await call("POST", admin, meetingId);
    expect(await loadSharedMeeting(tokenOf(live.body.url!))).not.toBeNull();
  });

  it("a private meeting: who can't see it can't share it; who can see it but didn't start it may only stop it", async () => {
    const db = adminClient();
    const { meetingId: priv } = await seedMeeting(orgId, admin.id);
    must("private", await db.from("meetings").update({ private: true }).eq("id", priv));
    // Not in it: the meeting isn't there.
    expect((await member.db.from("meetings").select("id").eq("id", priv).maybeSingle()).data).toBeNull();
    expect((await call("POST", member, priv)).status).toBe(404);
    expect((await call("DELETE", member, priv)).status).toBe(404);
    // In it (an attendee), not its starter, not an admin: no link made or copied, but may stop it.
    must("attendee", await db.from("meeting_attendees").insert({ meeting_id: priv, user_id: member.id, source: "calendar" }));
    expect((await member.db.from("meetings").select("id").eq("id", priv).maybeSingle()).data).not.toBeNull();
    expect((await call("POST", member, priv)).status).toBe(404);
    expect(await links(priv)).toEqual([]);
    const token = await create(admin, priv);
    expect(await shareLinkState(member.db, member.id, priv)).toEqual({ ok: true, shared: true, url: null, canCreate: false });
    expect((await call("POST", member, priv)).status).toBe(404);
    const off = await call("DELETE", member, priv);
    expect(off).toMatchObject({ status: 200, body: { shared: false, url: null, canCreate: false } });
    expect(await loadSharedMeeting(token)).toBeNull();

    // A private meeting the member started: theirs to share.
    const { meetingId: own } = await seedMeeting(orgId, member.id);
    must("own private", await db.from("meetings").update({ private: true }).eq("id", own));
    expect((await call("POST", member, own)).status).toBe(200);
  });

  it("a link that can't be read back is still shared: no URL, Sluta dela works, and a new link replaces it", async () => {
    const { meetingId: m } = await seedMeeting(orgId, admin.id);
    const old = await create(member, m);
    // As after a key change: the sealed copy no longer opens (here: sealed for another meeting).
    must("unreadable", await adminClient().from("meeting_share_links").update({ token_enc: sealToken(old, meetingId) }).eq("token_hash", hashShareToken(old)));
    expect(await loadSharedMeeting(old)).not.toBeNull();
    expect(await shareLinkState(member.db, member.id, m)).toEqual({ ok: true, shared: true, url: null, canCreate: true });
    // "Ny länk": a new token, the old one dead.
    const fresh = await create(member, m);
    expect(fresh).not.toBe(old);
    expect(await loadSharedMeeting(old)).toBeNull();
    expect(await loadSharedMeeting(fresh)).not.toBeNull();
    // And "Sluta dela" on an unreadable link stops it too.
    must("unreadable again", await adminClient().from("meeting_share_links").update({ token_enc: sealToken(fresh, meetingId) }).eq("token_hash", hashShareToken(fresh)));
    expect((await call("DELETE", member, m)).body).toMatchObject({ shared: false });
    expect(await loadSharedMeeting(fresh)).toBeNull();
    expect((await shareLinkState(member.db, member.id, m)) as { shared?: boolean }).toMatchObject({ shared: false });
  });

  it("the public read: the protocol only, the meeting's own title, no ids", async () => {
    const token = await create(member, meetingId);
    const shared = await loadSharedMeeting(token);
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
    const first = await create(member, meetingId);
    expect(await loadSharedMeeting(first)).not.toBeNull();
    const off = await call("DELETE", member, meetingId);
    expect(off).toEqual({ status: 200, body: { shared: false, url: null, canCreate: true } });
    expect(await loadSharedMeeting(first)).toBeNull();
    // The revoked row forgets its token.
    const dead = must("dead", await adminClient().from("meeting_share_links").select("token_enc, revoked_at, revoked_by").eq("token_hash", hashShareToken(first)).single()) as {
      token_enc: string | null;
      revoked_at: string | null;
      revoked_by: string | null;
    };
    expect(dead).toMatchObject({ token_enc: null, revoked_by: member.id });
    expect(dead.revoked_at).not.toBeNull();

    const second = await create(admin, meetingId);
    expect(second).not.toBe(first);
    expect(await loadSharedMeeting(second)).not.toBeNull();
    expect(await loadSharedMeeting(first)).toBeNull();
  });

  it("removed or leaving: the links you made in the org's meetings stop working; others' stay", async () => {
    const [kept, removed, leaver] = await Promise.all([createTestUser("shkept"), createTestUser("shremoved"), createTestUser("shleaver")]);
    for (const u of [kept, removed, leaver]) expect(await joinOrg(u.db, inviteCode)).toBe(orgId);
    const [a, b, c] = await Promise.all([seedMeeting(orgId, admin.id), seedMeeting(orgId, admin.id), seedMeeting(orgId, admin.id)]);
    const keptToken = await create(kept, a.meetingId);
    const removedToken = await create(removed, b.meetingId);
    const leaverToken = await create(leaver, c.meetingId);

    expect(await removeMember(admin.db, orgId, removed.id)).toBe("removed");
    expect(await loadSharedMeeting(removedToken)).toBeNull();
    expect(await leaveOrg(leaver.db, orgId)).toBe("removed");
    expect(await loadSharedMeeting(leaverToken)).toBeNull();
    expect(await loadSharedMeeting(keptToken)).not.toBeNull();
    // Revoked rows keep no copy of their token.
    const rows = must("rows", await adminClient().from("meeting_share_links").select("token_enc, revoked_at").in("token_hash", [hashShareToken(removedToken), hashShareToken(leaverToken)])) as {
      token_enc: string | null;
      revoked_at: string | null;
    }[];
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.token_enc === null && r.revoked_at !== null).toBe(true);
  });

  it("unknown, malformed, expired, and a deleted meeting: all null", async () => {
    expect(await loadSharedMeeting("A".repeat(43))).toBeNull();
    expect(await loadSharedMeeting("not-a-token")).toBeNull();
    const token = await create(admin, meetingId);
    must("expire", await adminClient().from("meeting_share_links").update({ expires_at: new Date(Date.now() - 1000).toISOString() }).eq("token_hash", hashShareToken(token)));
    expect(await loadSharedMeeting(token)).toBeNull();
    // An expired link is replaced on the next press.
    const fresh = await create(admin, meetingId);
    expect(fresh).not.toBe(token);
    expect(await loadSharedMeeting(fresh)).not.toBeNull();

    const { meetingId: gone } = await seedMeeting(orgId, admin.id);
    const t = await create(admin, gone);
    expect(await loadSharedMeeting(t)).not.toBeNull();
    must("delete", await adminClient().from("meetings").delete().eq("id", gone));
    expect(await loadSharedMeeting(t)).toBeNull();
  });

  it("lookups are rate limited per IP", async () => {
    const ip = `203.0.113.7-${Date.now()}`;
    // At most two one-minute windows are touched, so within 2 × limit + 1 lookups one is refused.
    let refusedAt = -1;
    for (let i = 0; i < 2 * LOOKUPS_PER_MINUTE + 1 && refusedAt < 0; i++) if (!(await mayLookUp(ip, adminClient()))) refusedAt = i;
    expect(refusedAt).toBeGreaterThanOrEqual(LOOKUPS_PER_MINUTE);
    expect(await mayLookUp(`${ip}-other`, adminClient())).toBe(true);
  });
});
