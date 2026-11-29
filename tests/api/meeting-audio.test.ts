import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonClient, countRows, createTestUser, hasLocalSupabase, seedMeeting, type TestUser } from "@/test/local-supabase";
import { createOrg, joinOrg } from "@/lib/db/orgs";

// Meeting audio (0079): the starter uploads chunks while the meeting runs; nobody but the service
// role (and through it, ADMIN_EMAILS on /admin) can read, list or write them; they go with the
// meeting, with the org, and 90 days after the meeting ended. Fictional bytes, never real audio.

const current = vi.hoisted(() => ({ db: null as SupabaseClient | null }));
const envState = vi.hoisted(() => ({ adminEmails: "" }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => current.db }));
vi.mock("@/lib/supabase/admin", async () => ({ supabaseAdmin: (await import("@/test/local-supabase")).adminClient }));
vi.mock("@/lib/env", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/env")>();
  const { testEnv } = await import("@/test/env");
  return { ...mod, getEnv: () => ({ ...mod.parseEnv({ ...testEnv }), ADMIN_EMAILS: envState.adminEmails }) };
});
const g = vi.hoisted(() => ({ trashDoc: vi.fn(async () => {}), getGoogleAuth: vi.fn(async (id: string) => ({ user: id })) }));
vi.mock("@/lib/docs/create", async (orig) => ({ ...(await orig<object>()), trashDoc: g.trashDoc }));
vi.mock("@/lib/google/client", async (orig) => ({ ...(await orig<object>()), getGoogleAuth: g.getGoogleAuth }));

const { POST: uploadRoute } = await import("@/app/api/meetings/[id]/audio/route");
const { GET: adminChunkRoute } = await import("@/app/api/admin/audio/[meetingId]/[seq]/route");
const { DELETE: deleteMeetingRoute } = await import("@/app/api/meetings/[id]/route");
const { DELETE: deleteOrgRoute } = await import("@/app/api/orgs/[id]/route");
const { cleanupExpiredAudio } = await import("@/lib/audio/storage");

const BUCKET = "meeting-audio";
/** Starts with the EBML magic number like every WebM file; the rest is fictional filler. */
const webm = (n = 2048) => {
  const b = new Uint8Array(n);
  b.set([0x1a, 0x45, 0xdf, 0xa3]);
  for (let i = 4; i < n; i++) b[i] = i % 251;
  return b;
};

const as = (user: TestUser | null) => {
  current.db = user ? user.db : anonClient();
};

function upload(meetingId: string, opts: { chunkId?: string; body?: Uint8Array; type?: string; durationMs?: number } = {}) {
  const body = opts.body ?? webm();
  return uploadRoute(
    new NextRequest(`https://x.test/api/meetings/${meetingId}/audio`, {
      method: "POST",
      body: body as BodyInit,
      headers: {
        "content-type": opts.type ?? "audio/webm",
        "x-audio-chunk-id": opts.chunkId ?? randomUUID(),
        "x-audio-started-at": new Date().toISOString(),
        "x-audio-duration-ms": String(opts.durationMs ?? 30_000),
      },
    }),
    { params: Promise.resolve({ id: meetingId }) },
  );
}

async function objects(orgId: string, meetingId: string): Promise<string[]> {
  const { data, error } = await adminClient().storage.from(BUCKET).list(`${orgId}/${meetingId}`);
  if (error) throw new Error(error.message);
  return (data ?? []).map((o) => o.name).sort();
}

async function inviteCode(orgId: string): Promise<string> {
  const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
  return data!.invite_code as string;
}

/** A meeting that started an hour ago, so its chunks fit the wall-clock check. */
async function liveMeeting(org: string, by: string): Promise<string> {
  const { meetingId } = await seedMeeting(org, by, "live");
  await setMeeting(meetingId, { started_at: new Date(Date.now() - 3_600_000).toISOString() });
  return meetingId;
}

/** Move every chunk out of the last minute, so each test starts with a fresh rate window. */
async function clearRateWindow() {
  const { error } = await adminClient().from("meeting_audio_chunks").update({ created_at: new Date(Date.now() - 120_000).toISOString() }).gt("created_at", new Date(Date.now() - 120_000).toISOString());
  if (error) throw new Error(error.message);
}

async function setMeeting(meetingId: string, patch: Record<string, unknown>) {
  const { error } = await adminClient().from("meetings").update(patch).eq("id", meetingId);
  if (error) throw new Error(error.message);
}

describe.skipIf(!hasLocalSupabase)("meeting audio (0079)", () => {
  let starter: TestUser;
  let orgAdmin: TestUser;
  let member: TestUser;
  let outsider: TestUser;
  let orgId: string;

  beforeAll(async () => {
    [orgAdmin, starter, member, outsider] = await Promise.all([
      createTestUser("au-adm"),
      createTestUser("au-start"),
      createTestUser("au-mem"),
      createTestUser("au-out"),
    ]);
    const r = await createOrg(orgAdmin.db, "Ljudföreningen");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
    const code = await inviteCode(orgId);
    expect(await joinOrg(starter.db, code)).toBe(orgId);
    expect(await joinOrg(member.db, code)).toBe(orgId);
  });

  beforeEach(clearRateWindow);

  describe("upload", () => {
    it("the starter's chunks land at <org>/<meeting>/<seq>.webm, in order, and a retry keeps its seq", async () => {
      const meetingId = await liveMeeting(orgId, starter.id);
      as(starter);
      const first = randomUUID();
      const r0 = await upload(meetingId, { chunkId: first });
      expect(r0.status).toBe(200);
      expect(await r0.json()).toMatchObject({ ok: true, seq: 0 });
      // The same chunk again (a retry): the same seq, still one file.
      expect(await (await upload(meetingId, { chunkId: first })).json()).toMatchObject({ seq: 0 });
      // A reload: a new page, new chunk ids, the sequence continues.
      expect(await (await upload(meetingId)).json()).toMatchObject({ seq: 1 });
      expect(await objects(orgId, meetingId)).toEqual(["0.webm", "1.webm"]);
      const { data: rows } = await adminClient().from("meeting_audio_chunks").select("seq, org_id, bytes, duration_ms, uploaded_at").eq("meeting_id", meetingId).order("seq");
      expect(rows).toHaveLength(2);
      expect(rows![0]).toMatchObject({ seq: 0, org_id: orgId, bytes: 2048, duration_ms: 30_000 });
      expect(rows![0].uploaded_at).not.toBeNull();
    });

    it("only the starter: not an org admin, not a member, not an outsider, not signed out", async () => {
      const meetingId = await liveMeeting(orgId, starter.id);
      as(orgAdmin);
      expect((await upload(meetingId)).status).toBe(403);
      as(member);
      expect((await upload(meetingId)).status).toBe(403);
      as(outsider);
      expect((await upload(meetingId)).status).toBe(404);
      as(null);
      expect((await upload(meetingId)).status).toBe(401);
      expect(await objects(orgId, meetingId)).toEqual([]);
      expect(await countRows("meeting_audio_chunks", "meeting_id", meetingId)).toBe(0);
    });

    it("only while the meeting runs (plus a short grace for the last chunk), never a Testmöte", async () => {
      const meetingId = await liveMeeting(orgId, starter.id);
      as(starter);
      await setMeeting(meetingId, { status: "ending" });
      expect((await upload(meetingId)).status).toBe(200);
      await setMeeting(meetingId, { status: "done", ended_at: new Date(Date.now() - 60_000).toISOString() });
      expect((await upload(meetingId)).status).toBe(200);
      await setMeeting(meetingId, { ended_at: new Date(Date.now() - 60 * 60_000).toISOString() });
      expect((await upload(meetingId)).status).toBe(409);

      const test = await liveMeeting(orgId, starter.id);
      await setMeeting(test, { is_test: true });
      expect((await upload(test)).status).toBe(409);
      expect(await objects(orgId, test)).toEqual([]);
    });

    it("limits: 6 new chunks a minute per user, 4 h 15 min and 70 MB a meeting, never more audio than time passed", async () => {
      as(starter);
      const a = await liveMeeting(orgId, starter.id);
      for (let i = 0; i < 6; i++) expect((await upload(a, { durationMs: 1000 })).status, `chunk ${i}`).toBe(200);
      const seventh = await upload(a, { durationMs: 1000 });
      expect(seventh.status).toBe(429);
      expect(await seventh.json()).toMatchObject({ error: "rate" });
      // A retry of a known chunk is never rate limited (it keeps its seq).
      const known = (await adminClient().from("meeting_audio_chunks").select("chunk_id").eq("meeting_id", a).eq("seq", 0).single()).data!.chunk_id as string;
      expect((await upload(a, { chunkId: known, durationMs: 1000 })).status).toBe(200);
      await clearRateWindow();

      // Near the caps (seeded rows): over 4 h 15 min of audio, or over 70 MB, is refused for good.
      const b = await liveMeeting(orgId, starter.id);
      await setMeeting(b, { started_at: new Date(Date.now() - 6 * 3_600_000).toISOString() });
      const seed = (seq: number, durationMs: number, bytes: number) =>
        adminClient().from("meeting_audio_chunks").insert({ meeting_id: b, org_id: orgId, seq, chunk_id: randomUUID(), uploaded_by: starter.id, started_at: new Date(Date.now() - 5 * 3_600_000).toISOString(), duration_ms: durationMs, bytes, created_at: new Date(Date.now() - 3_600_000).toISOString() });
      for (let i = 0; i < 26; i++) expect((await seed(i, 600_000, 1000)).error).toBeNull(); // 4 h 20 min
      const long = await upload(b, { durationMs: 1000 });
      expect(long.status).toBe(409);
      expect(await long.json()).toMatchObject({ error: "too_long" });

      const c = await liveMeeting(orgId, starter.id);
      expect((await adminClient().from("meeting_audio_chunks").insert({ meeting_id: c, org_id: orgId, seq: 0, chunk_id: randomUUID(), uploaded_by: starter.id, started_at: new Date().toISOString(), duration_ms: 1000, bytes: 69_999_000, created_at: new Date(Date.now() - 3_600_000).toISOString() })).error).toBeNull();
      const big = await upload(c, { durationMs: 1000 });
      expect(big.status).toBe(409);
      expect(await big.json()).toMatchObject({ error: "too_large" });

      // A meeting that started just now can't have 10 minutes of audio yet.
      const { meetingId: d } = await seedMeeting(orgId, starter.id, "live");
      const early = await upload(d, { durationMs: 600_000 });
      expect(early.status).toBe(409);
      expect(await early.json()).toMatchObject({ error: "wall_clock" });
      expect((await upload(d, { durationMs: 20_000 })).status).toBe(200);
    });

    it("checks the type and the size, and that it really is WebM", async () => {
      const meetingId = await liveMeeting(orgId, starter.id);
      as(starter);
      expect((await upload(meetingId, { type: "audio/mpeg" })).status).toBe(415);
      expect((await upload(meetingId, { body: new TextEncoder().encode("not audio at all") })).status).toBe(415);
      expect((await upload(meetingId, { body: webm(1_600_000) })).status).toBe(413);
      expect((await upload(meetingId, { body: new Uint8Array(0) })).status).toBe(400);
      expect((await upload(meetingId, { durationMs: -5 })).status).toBe(400);
      expect(await objects(orgId, meetingId)).toEqual([]);
    });
  });

  describe("nobody but the service role reads it", () => {
    it("no signed-in user can read, list, sign or write the objects, or see the rows", async () => {
      const meetingId = await liveMeeting(orgId, starter.id);
      as(starter);
      expect((await upload(meetingId)).status).toBe(200);
      const path = `${orgId}/${meetingId}/0.webm`;
      for (const u of [starter, orgAdmin, member, outsider]) {
        const storage = u.db.storage.from(BUCKET);
        expect((await storage.download(path)).error, u.email).not.toBeNull();
        expect((await storage.createSignedUrl(path, 60)).error, u.email).not.toBeNull();
        expect((await storage.list(`${orgId}/${meetingId}`)).data ?? [], u.email).toHaveLength(0);
        expect((await storage.list(orgId)).data ?? [], u.email).toHaveLength(0);
        expect((await storage.upload(`${orgId}/${meetingId}/9.webm`, webm(), { contentType: "audio/webm" })).error, u.email).not.toBeNull();
        await storage.remove([path]);
        const { data: rows } = await u.db.from("meeting_audio_chunks").select("seq").eq("meeting_id", meetingId);
        expect(rows ?? [], u.email).toHaveLength(0);
        expect((await u.db.rpc("reserve_audio_chunk", { p_meeting_id: meetingId, p_user_id: u.id, p_chunk_id: randomUUID(), p_started_at: new Date().toISOString(), p_duration_ms: 1, p_bytes: 1 })).error, u.email).not.toBeNull();
        expect((await u.db.rpc("audio_expired_objects")).error, u.email).not.toBeNull();
        expect((await u.db.rpc("audio_object_names", { p_org_id: orgId })).error, u.email).not.toBeNull();
        expect((await u.db.rpc("admin_audio_meetings")).error, u.email).not.toBeNull();
      }
      const anon = anonClient();
      expect((await anon.storage.from(BUCKET).download(path)).error).not.toBeNull();
      const { data: pub } = adminClient().storage.from(BUCKET).getPublicUrl(path);
      expect((await fetch(pub.publicUrl)).ok).toBe(false);
      // Still there: nobody's remove went through.
      expect(await objects(orgId, meetingId)).toEqual(["0.webm"]);
    });

    it("the admin route plays a chunk for ADMIN_EMAILS only; everyone else gets a 404", async () => {
      const meetingId = await liveMeeting(orgId, starter.id);
      as(starter);
      expect((await upload(meetingId)).status).toBe(200);
      const get = (seq: string) =>
        adminChunkRoute(new NextRequest(`https://x.test/api/admin/audio/${meetingId}/${seq}`), { params: Promise.resolve({ meetingId, seq }) });
      envState.adminEmails = "";
      as(orgAdmin);
      expect((await get("0")).status).toBe(404); // ADMIN_EMAILS unset: nobody (fails closed)
      envState.adminEmails = `someone-else@test.local, ${orgAdmin.email}`;
      as(starter);
      expect((await get("0")).status).toBe(404);
      as(member);
      expect((await get("0")).status).toBe(404);
      as(null);
      expect((await get("0")).status).toBe(404);
      as(orgAdmin);
      const ok = await get("0");
      expect(ok.status).toBe(200);
      expect(ok.headers.get("content-type")).toBe("audio/webm");
      expect(ok.headers.get("cache-control")).toContain("no-store");
      expect(new Uint8Array(await ok.arrayBuffer()).slice(0, 4)).toEqual(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]));
      expect((await get("7")).status).toBe(404);
      envState.adminEmails = "";
    });
  });

  describe("retention", () => {
    it("Radera mötet removes its audio at once", async () => {
      const meetingId = await liveMeeting(orgId, starter.id);
      as(starter);
      expect((await upload(meetingId)).status).toBe(200);
      expect((await upload(meetingId)).status).toBe(200);
      await setMeeting(meetingId, { status: "done", ended_at: new Date().toISOString() });
      expect(await objects(orgId, meetingId)).toHaveLength(2);
      const res = await deleteMeetingRoute(new NextRequest(`https://x.test/api/meetings/${meetingId}`, { method: "DELETE" }), {
        params: Promise.resolve({ id: meetingId }),
      });
      expect(res.status).toBe(200);
      expect(await objects(orgId, meetingId)).toEqual([]);
      expect(await countRows("meeting_audio_chunks", "meeting_id", meetingId)).toBe(0);
    });

    it("deleting the org removes every meeting's audio", async () => {
      const owner = await createTestUser("au-own");
      const r = await createOrg(owner.db, "Kortlivade föreningen");
      if (!r.ok) throw new Error("org");
      const meetingId = await liveMeeting(r.id, owner.id);
      as(owner);
      expect((await upload(meetingId)).status).toBe(200);
      await setMeeting(meetingId, { status: "done", ended_at: new Date().toISOString() });
      const res = await deleteOrgRoute(
        new NextRequest(`https://x.test/api/orgs/${r.id}`, {
          method: "DELETE",
          body: JSON.stringify({ confirmName: "Kortlivade föreningen" }),
          headers: { "content-type": "application/json" },
        }),
        { params: Promise.resolve({ id: r.id }) },
      );
      expect(res.status).toBe(200);
      expect(await objects(r.id, meetingId)).toEqual([]);
    });

    it("the daily cleanup deletes audio 90 days after the meeting ended, and audio whose meeting is gone", async () => {
      const admin = adminClient();
      const put = async (org: string, meeting: string, seq: number) => {
        const { error } = await admin.storage.from(BUCKET).upload(`${org}/${meeting}/${seq}.webm`, webm(), { contentType: "audio/webm" });
        if (error) throw new Error(error.message);
      };
      const day = 86_400_000;
      const { meetingId: old } = await seedMeeting(orgId, starter.id, "done");
      const { meetingId: recent } = await seedMeeting(orgId, starter.id, "done");
      const { meetingId: live } = await seedMeeting(orgId, starter.id, "live");
      const { meetingId: abandoned } = await seedMeeting(orgId, starter.id, "abandoned");
      await setMeeting(old, { ended_at: new Date(Date.now() - 91 * day).toISOString() });
      await setMeeting(recent, { ended_at: new Date(Date.now() - 89 * day).toISOString() });
      // A meeting that runs (on paper) since long ago keeps its audio…
      await setMeeting(live, { started_at: new Date(Date.now() - 120 * day).toISOString() });
      // …as long as it recorded something within 90 days (here: yesterday).
      expect((await admin.from("meeting_audio_chunks").insert({ meeting_id: live, org_id: orgId, seq: 0, chunk_id: randomUUID(), uploaded_by: starter.id, started_at: new Date(Date.now() - day).toISOString(), duration_ms: 1000, bytes: 10, created_at: new Date(Date.now() - day).toISOString() })).error).toBeNull();
      // Stuck in live for days (past 4 h + 24 h): 90 days from its last chunk.
      const { meetingId: stuck } = await seedMeeting(orgId, starter.id, "live");
      await setMeeting(stuck, { started_at: new Date(Date.now() - 100 * day).toISOString() });
      const { error: stuckRow } = await admin.from("meeting_audio_chunks").insert({ meeting_id: stuck, org_id: orgId, seq: 0, chunk_id: randomUUID(), uploaded_by: starter.id, started_at: new Date(Date.now() - 100 * day).toISOString(), duration_ms: 1000, bytes: 10, created_at: new Date(Date.now() - 91 * day).toISOString() });
      expect(stuckRow).toBeNull();
      // Abandoned without an end: counted from its last heartbeat.
      await setMeeting(abandoned, { started_at: new Date(Date.now() - 100 * day).toISOString(), last_heartbeat_at: new Date(Date.now() - 95 * day).toISOString() });
      for (const m of [old, live, abandoned, stuck]) await put(orgId, m, 0);
      as(starter);
      await setMeeting(recent, { status: "live" });
      expect((await upload(recent)).status).toBe(200); // a row too, for the row cleanup
      await setMeeting(recent, { status: "done" });
      // Orphan: its meeting is gone without passing through the app (an org's cascade, say).
      const orphan = randomUUID();
      await put(orgId, orphan, 0);

      const result = await cleanupExpiredAudio();
      expect(result.objectsDeleted).toBeGreaterThanOrEqual(4);
      expect(await objects(orgId, old)).toEqual([]);
      expect(await objects(orgId, abandoned)).toEqual([]);
      expect(await objects(orgId, orphan)).toEqual([]);
      expect(await objects(orgId, stuck)).toEqual([]);
      expect(await countRows("meeting_audio_chunks", "meeting_id", stuck)).toBe(0);
      expect(await objects(orgId, recent)).toEqual(["0.webm"]);
      expect(await objects(orgId, live)).toEqual(["0.webm"]);

      // On day 91 the recent one goes too, rows and all.
      await setMeeting(recent, { ended_at: new Date(Date.now() - 91 * day).toISOString() });
      const again = await cleanupExpiredAudio();
      expect(again.rowsDeleted).toBeGreaterThanOrEqual(1);
      expect(await objects(orgId, recent)).toEqual([]);
      expect(await countRows("meeting_audio_chunks", "meeting_id", recent)).toBe(0);
    });
  });
});
