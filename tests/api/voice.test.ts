import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonClient, countRows, createTestUser, hasLocalSupabase, seedMeeting, type TestUser } from "@/test/local-supabase";
import { createOrg, joinOrg } from "@/lib/db/orgs";

// Röster (0081): voice profiles, the identification queue and its webhook. pyannote is mocked:
// no paid call ever leaves a test. Every id, voiceprint and byte here is fictional.

const current = vi.hoisted(() => ({ db: null as SupabaseClient | null }));
const scheduled = vi.hoisted(() => [] as (() => unknown)[]);
const envState = vi.hoisted(() => ({ voiceOn: true, key: "pyannote-test-key" as string | undefined, price: 0.16 as number | undefined }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: (fn: () => unknown) => void scheduled.push(fn),
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => current.db }));
vi.mock("@/lib/supabase/admin", async () => ({ supabaseAdmin: (await import("@/test/local-supabase")).adminClient }));
vi.mock("@/lib/env", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/env")>();
  const { testEnv } = await import("@/test/env");
  const base = mod.parseEnv({ ...testEnv, APP_URL: "https://simonsays.test" });
  // The shared test database holds other tests' spend: only the voice cap is under test here.
  return { ...mod, getEnv: () => ({ ...base, GLOBAL_DAILY_USD: 1_000_000, VOICE_ID_ENABLED: envState.voiceOn, PYANNOTE_API_KEY: envState.key, PYANNOTE_USD_PER_HOUR: envState.price, PYANNOTE_USD_PER_VOICEPRINT: envState.price === undefined ? undefined : 0.017 }) };
});
const py = vi.hoisted(() => ({
  uploadMedia: vi.fn(async (key: string) => `media://${key}`),
  startVoiceprint: vi.fn(async () => `vp-${Math.random().toString(36).slice(2)}`),
  startIdentify: vi.fn(async (_req: { url: string; voiceprints: { label: string; voiceprint: string }[]; webhook?: string }) => `id-${Math.random().toString(36).slice(2)}`),
  getJob: vi.fn(async (id: string): Promise<{ id: string; status: string; output?: unknown }> => ({ id, status: "running" })),
}));
vi.mock("@/lib/voice/pyannote", async (importOriginal) => ({ ...(await importOriginal<object>()), ...py }));

const { POST: uploadRoute } = await import("@/app/api/meetings/[id]/audio/route");
const { POST: enrolRoute } = await import("@/app/api/voice/enrol/route");
const { POST: testRoute } = await import("@/app/api/voice/test/route");
const { pruneVoiceTests, testMyVoice, TEST_BITRATE_FLOOR_BPS } = await import("@/lib/voice/self-test");
const { POST: webhookRoute } = await import("@/app/api/webhooks/pyannote/route");
const { webhookToken, drainVoiceJobs } = await import("@/lib/voice/jobs");
const { enrolVoice } = await import("@/lib/voice/enrol");
const { loadSpeakerView } = await import("@/lib/names/speakers");
const { decrypt, encrypt } = await import("@/lib/crypto");
const { VOICE_CONSENT_VERSION, TEST_MAX_BYTES } = await import("@/lib/voice/consent");
const { identifyUsd, MIN_BILLED_SECONDS } = await import("@/lib/voice/spend");

/** A fictional voiceprint: base64 of filler bytes. */
const fakePrint = (seed: number) => Buffer.from(Array.from({ length: 1000 }, (_, i) => (i * seed) % 251)).toString("base64");
const webm = (n = 4096) => {
  const b = new Uint8Array(n);
  b.set([0x1a, 0x45, 0xdf, 0xa3]);
  for (let i = 4; i < n; i++) b[i] = i % 251;
  return b;
};
const as = (user: TestUser | null) => {
  current.db = user ? user.db : anonClient();
};
const isPermissionDenied = (error: { message: string } | null) => Boolean(error && /permission denied/i.test(error.message));
const runScheduled = async () => {
  const jobs = scheduled.splice(0);
  for (const j of jobs) await j();
};

async function enrolDirect(userId: string, seed: number) {
  const { error } = await adminClient()
    .from("voice_profiles")
    .upsert({ user_id: userId, voiceprint_enc: encrypt(fakePrint(seed)), consent_at: new Date().toISOString(), consent_version: VOICE_CONSENT_VERSION });
  if (error) throw new Error(error.message);
}

async function inviteCode(orgId: string): Promise<string> {
  const { data } = await adminClient().from("orgs").select("invite_code").eq("id", orgId).single();
  return data!.invite_code as string;
}

async function liveMeeting(org: string, by: string) {
  const seeded = await seedMeeting(org, by, "live");
  await adminClient().from("meetings").update({ started_at: new Date(Date.now() - 3_600_000).toISOString() }).eq("id", seeded.meetingId);
  return seeded;
}

function upload(meetingId: string, startedAt = new Date()) {
  return uploadRoute(
    new NextRequest(`https://x.test/api/meetings/${meetingId}/audio`, {
      method: "POST",
      body: webm() as BodyInit,
      headers: { "content-type": "audio/webm", "x-audio-chunk-id": randomUUID(), "x-audio-started-at": startedAt.toISOString(), "x-audio-duration-ms": "30000" },
    }),
    { params: Promise.resolve({ id: meetingId }) },
  );
}

function webhook(meetingId: string, seq: number, jobId: string, token = webhookToken(meetingId, seq)) {
  return webhookRoute(
    new NextRequest(`https://simonsays.test/api/webhooks/pyannote?m=${meetingId}&s=${seq}&k=${encodeURIComponent(token)}`, {
      method: "POST",
      body: JSON.stringify({ jobId, status: "succeeded", output: { forged: true } }),
      headers: { "content-type": "application/json" },
    }),
  );
}

describe.skipIf(!hasLocalSupabase)("Röster (0081)", () => {
  let simon: TestUser;
  let anna: TestUser;
  let outsider: TestUser;
  let orgId: string;

  beforeAll(async () => {
    [simon, anna, outsider] = await Promise.all([createTestUser("vo-simon"), createTestUser("vo-anna"), createTestUser("vo-out")]);
    const r = await createOrg(simon.db, "Röstföreningen");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
    expect(await joinOrg(anna.db, await inviteCode(orgId))).toBe(orgId);
    // Anna's name in the förening (linked to her account): what a recognised line says.
    await adminClient().from("people").insert({ org_id: orgId, name: "Anna Ek", member_user_id: anna.id });
  });

  beforeEach(async () => {
    // Each test starts with a fresh upload rate window (6 chunks a minute per user, 0079).
    await adminClient().from("meeting_audio_chunks").update({ created_at: new Date(Date.now() - 120_000).toISOString() }).gt("created_at", new Date(Date.now() - 120_000).toISOString());
    envState.voiceOn = true;
    envState.key = "pyannote-test-key";
    envState.price = 0.16;
    await adminClient().from("voice_alerts").delete().gte("day", "2000-01-01");
    scheduled.length = 0;
    for (const f of Object.values(py)) f.mockClear();
  });

  describe("data and access", () => {
    it("no signed-in user (not even the owner) and no visitor reads or writes the voice tables", async () => {
      await enrolDirect(simon.id, 3);
      for (const table of ["voice_profiles", "voice_turns", "audio_voice_jobs", "voice_enrolments", "voice_tests", "voice_alerts"]) {
        for (const db of [simon.db, anna.db, anonClient()]) {
          const { error } = await db.from(table).select("*").limit(1);
          expect(isPermissionDenied(error), `select ${table}: ${error?.message}`).toBe(true);
        }
        const { error: w } = await simon.db.from(table).insert({});
        expect(isPermissionDenied(w), `insert ${table}: ${w?.message}`).toBe(true);
      }
      // The service-only functions are not callable by a user.
      for (const [fn, args] of [
        ["voice_candidates", { p_meeting_id: randomUUID() }],
        ["voice_names", { p_meeting_id: randomUUID(), p_user_ids: [simon.id] }],
        ["apply_voice_result", { p_meeting_id: randomUUID(), p_seq: 0, p_job_id: "x", p_offset_ms: 0, p_billed_seconds: 0, p_turns: [] }],
        ["reserve_voice_spend", { p_org_id: orgId, p_usd: 1, p_voice_cap: 1000, p_global_cap: 1000 }],
        ["claim_voice_alert", { p_kind: "access" }],
        ["claim_voice_enrolment", { p_user_id: simon.id, p_max: 99 }],
        ["claim_voice_test", { p_user_id: simon.id, p_max: 99 }],
        ["reserve_follow_spend", { p_seconds: 35, p_usd: 0.01, p_global_day_cap_secs: 1_000_000, p_global_usd_cap: 1000 }],
      ] as const) {
        const { error } = await simon.db.rpc(fn, args);
        expect(error, fn).not.toBeNull();
      }
    });

    it("my_voice_profile tells only one's own state, never the voiceprint", async () => {
      await enrolDirect(simon.id, 3);
      await adminClient().from("voice_profiles").delete().eq("user_id", outsider.id);
      const { data: mine } = await simon.db.rpc("my_voice_profile");
      expect(mine).toHaveLength(1);
      expect(Object.keys(mine![0]).sort()).toEqual(["consent_version", "created_at", "enrolled"]);
      expect(mine![0]).toMatchObject({ enrolled: true, consent_version: VOICE_CONSENT_VERSION });
      const { data: theirs } = await outsider.db.rpc("my_voice_profile");
      expect(theirs![0]).toMatchObject({ enrolled: false, created_at: null });
    });

    it("Ta bort min röst: one's own row at once, with its matches; never anyone else's", async () => {
      await enrolDirect(simon.id, 3);
      await enrolDirect(anna.id, 5);
      const { meetingId } = await liveMeeting(orgId, simon.id);
      const now = Date.now();
      await adminClient().from("voice_turns").insert([
        { meeting_id: meetingId, seq: 0, turn: 0, user_id: simon.id, start_at: new Date(now).toISOString(), end_at: new Date(now + 5000).toISOString(), confidence: 90 },
        { meeting_id: meetingId, seq: 0, turn: 1, user_id: anna.id, start_at: new Date(now + 5000).toISOString(), end_at: new Date(now + 9000).toISOString(), confidence: 88 },
      ]);
      const { data } = await simon.db.rpc("delete_my_voice_profile");
      expect(data).toBe(true);
      expect(await countRows("voice_profiles", "user_id", simon.id)).toBe(0);
      expect(await countRows("voice_turns", "user_id", simon.id)).toBe(0);
      expect(await countRows("voice_profiles", "user_id", anna.id)).toBe(1);
      expect(await countRows("voice_turns", "user_id", anna.id)).toBe(1);
      expect((await anonClient().rpc("delete_my_voice_profile")).data ?? false).toBe(false);
    });

    it("an account's deletion takes its voice profile and matches with it", async () => {
      const gone = await createTestUser("vo-gone");
      await enrolDirect(gone.id, 7);
      await adminClient().from("voice_enrolments").insert({ user_id: gone.id });
      expect((await adminClient().auth.admin.deleteUser(gone.id)).error).toBeNull();
      expect(await countRows("voice_profiles", "user_id", gone.id)).toBe(0);
      expect(await countRows("voice_enrolments", "user_id", gone.id)).toBe(0);
    });

    it("the förening sees how many have enrolled, never who; an outsider sees nothing", async () => {
      await enrolDirect(simon.id, 3);
      await enrolDirect(anna.id, 5);
      expect((await anna.db.rpc("org_voice_count", { p_org_id: orgId })).data).toBe(2);
      expect((await outsider.db.rpc("org_voice_count", { p_org_id: orgId })).data).toBeNull();
    });
  });

  describe("enrolment (pyannote mocked)", () => {
    it("stores only the encrypted voiceprint; refuses an old consent and non-audio before any paid call", async () => {
      await adminClient().from("voice_profiles").delete().eq("user_id", outsider.id);
      await adminClient().from("voice_enrolments").delete().eq("user_id", outsider.id);
      const print = fakePrint(11);
      py.getJob.mockImplementation(async (id: string) => ({ id, status: "succeeded", output: { voiceprint: print } }));
      as(outsider);
      const bad = await enrolRoute(new NextRequest("https://x.test/api/voice/enrol", { method: "POST", body: webm() as BodyInit, headers: { "x-voice-consent": "1999-01-01" } }));
      expect(bad.status).toBe(400);
      const notAudio = await enrolRoute(new NextRequest("https://x.test/api/voice/enrol", { method: "POST", body: new Uint8Array(500) as BodyInit, headers: { "x-voice-consent": VOICE_CONSENT_VERSION } }));
      expect(notAudio.status).toBe(415);
      expect(py.uploadMedia).not.toHaveBeenCalled();

      const res = await enrolVoice(outsider.id, webm(), VOICE_CONSENT_VERSION, { sleep: async () => {} });
      expect(res).toEqual({ ok: true });
      expect(py.uploadMedia).toHaveBeenCalledTimes(1);
      const { data: row } = await adminClient().from("voice_profiles").select("*").eq("user_id", outsider.id).single();
      expect(row!.voiceprint_enc).not.toContain(print.slice(0, 40));
      expect(decrypt(row!.voiceprint_enc as string)).toBe(print);
      expect(row!.consent_version).toBe(VOICE_CONSENT_VERSION);
    });

    it("five attempts an hour", async () => {
      const u = await createTestUser("vo-rate");
      py.getJob.mockImplementation(async (id: string) => ({ id, status: "failed" }));
      for (let i = 0; i < 5; i++) expect((await enrolVoice(u.id, webm(), VOICE_CONSENT_VERSION, { sleep: async () => {} })).ok).toBe(false);
      expect(await enrolVoice(u.id, webm(), VOICE_CONSENT_VERSION, { sleep: async () => {} })).toEqual({ ok: false, reason: "rate" });
    });

    it("signed out: 401", async () => {
      as(null);
      expect((await enrolRoute(new NextRequest("https://x.test/api/voice/enrol", { method: "POST", body: webm() as BodyInit }))).status).toBe(401);
    });
  });

  describe("Testa: a short clip against one's own voiceprint only (pyannote mocked)", () => {
    const answer = (label: string, confidence: number) =>
      py.getJob.mockImplementation(async (id: string) => ({
        id,
        status: "succeeded",
        output: {
          // A clip read in full: enough speech for a verdict (align.ts MIN_TEST_SPEECH_S).
          diarization: [{ speaker: "SPEAKER_00", start: 0.5, end: 12 }],
          voiceprints: [{ speaker: "SPEAKER_00", match: label, confidence: { [label]: confidence } }],
        },
      }));
    const instant = { sleep: async () => {} };

    it("signed out: 401; no voice yet: 409; not audio: 415 — all before any paid call", async () => {
      as(null);
      expect((await testRoute(new NextRequest("https://x.test/api/voice/test", { method: "POST", body: webm() as BodyInit }))).status).toBe(401);
      const fresh = await createTestUser("vo-test-none");
      as(fresh);
      expect((await testRoute(new NextRequest("https://x.test/api/voice/test", { method: "POST", body: webm() as BodyInit }))).status).toBe(409);
      await enrolDirect(fresh.id, 5);
      expect((await testRoute(new NextRequest("https://x.test/api/voice/test", { method: "POST", body: new Uint8Array(500) as BodyInit }))).status).toBe(415);
      expect((await testRoute(new NextRequest("https://x.test/api/voice/test", { method: "POST", body: webm(TEST_MAX_BYTES + 1) as BodyInit }))).status).toBe(413);
      expect(py.uploadMedia).not.toHaveBeenCalled();
      expect(py.startIdentify).not.toHaveBeenCalled();
    });

    it("sends only the user's own voiceprint, keeps no clip and no result, and answers on the meeting bars", async () => {
      const me = await createTestUser("vo-test-me");
      const other = await createTestUser("vo-test-other");
      await enrolDirect(me.id, 7);
      await enrolDirect(other.id, 11);
      answer(me.id, 92);
      as(me);
      const res = await testRoute(new NextRequest("https://x.test/api/voice/test", { method: "POST", body: webm() as BodyInit }));
      expect(res.status).toBe(200);
      // Only the band and the score in steps of 10: never the exact number.
      expect(await res.json()).toEqual({ outcome: "match", confidence: 90 });
      expect(py.uploadMedia).toHaveBeenCalledTimes(1);
      expect(py.uploadMedia.mock.calls[0][0]).toMatch(/^test-[0-9a-f-]{36}$/);
      const sent = py.startIdentify.mock.calls[0][0];
      expect(sent.voiceprints).toEqual([{ label: me.id, voiceprint: fakePrint(7) }]);
      expect(sent.webhook).toBeUndefined();
      // Nothing of the clip or the answer is stored: only that a test was claimed (who, when).
      expect(await countRows("voice_turns", "user_id", me.id)).toBe(0);
      const { data: claims } = await adminClient().from("voice_tests").select("*").eq("user_id", me.id);
      expect(claims).toHaveLength(1);
      expect(Object.keys(claims![0]).sort()).toEqual(["at", "id", "user_id"]);

      answer(me.id, 61);
      expect(await testMyVoice(me.id, webm(), instant)).toEqual({ ok: true, outcome: "near", confidence: 60 });
      answer(me.id, 30);
      answer(me.id, 69);
      expect(await testMyVoice(me.id, webm(), instant)).toEqual({ ok: true, outcome: "near", confidence: 60 });
      answer(me.id, 30);
      expect(await testMyVoice(me.id, webm(), instant)).toEqual({ ok: true, outcome: "miss", confidence: 30 });
      // An answer about someone else's label counts for nothing.
      answer(other.id, 99);
      expect(await testMyVoice(me.id, webm(), instant)).toEqual({ ok: true, outcome: "miss", confidence: 0 });
      // A failed job (another user: five tests a day each).
      const again = await createTestUser("vo-test-failed");
      await enrolDirect(again.id, 31);
      // Too little speech to judge (prod 2026-12-06: ~4 s scored 16 for the user's own voice): no score.
      py.getJob.mockImplementation(async (id: string) => ({
        id,
        status: "succeeded",
        output: { diarization: [{ speaker: "SPEAKER_00", start: 0.7, end: 4.9 }], voiceprints: [{ speaker: "SPEAKER_00", match: again.id, confidence: { [again.id]: 16 } }] },
      }));
      expect(await testMyVoice(again.id, webm(), instant)).toEqual({ ok: true, outcome: "short" });
      py.getJob.mockImplementation(async (id: string) => ({ id, status: "failed" }));
      expect(await testMyVoice(again.id, webm(), instant)).toEqual({ ok: false, reason: "failed" });
    });

    it("books what pyannote could bill for the bytes sent: a full-size clip at the lowest bitrate", async () => {
      const u = await createTestUser("vo-test-cost");
      await enrolDirect(u.id, 19);
      answer(u.id, 90);
      const day = async () => Number((await adminClient().rpc("voice_day_usd")).data ?? 0);
      const before = await day();
      expect((await testMyVoice(u.id, webm(TEST_MAX_BYTES), instant)).ok).toBe(true);
      // At a 6 kbit/s floor (a crafted low-bitrate clip can't hold more): 128 KB is 171 s.
      const worst = Math.ceil((TEST_MAX_BYTES * 8) / TEST_BITRATE_FLOOR_BPS);
      expect(worst).toBe(171);
      // The ledger keeps six decimals: 171 s is 0.0076, 20 s would be 0.000889.
      expect((await day()) - before).toBeCloseTo(identifyUsd(worst, 0.16), 5);
      // A short clip is booked as pyannote's minimum.
      const mid = await day();
      expect((await testMyVoice(u.id, webm(), instant)).ok).toBe(true);
      expect((await day()) - mid).toBeCloseTo(identifyUsd(MIN_BILLED_SECONDS, 0.16), 5);
    });

    it("accepts the test and the enrolment from this site only (Sec-Fetch-Site / Origin)", async () => {
      const u = await createTestUser("vo-test-origin");
      await enrolDirect(u.id, 23);
      as(u);
      for (const [route, url] of [
        [testRoute, "https://x.test/api/voice/test"],
        [enrolRoute, "https://x.test/api/voice/enrol"],
      ] as const) {
        for (const headers of [{ "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { origin: "https://evil.test" }] as Record<string, string>[]) {
          const res = await route(new NextRequest(url, { method: "POST", body: webm() as BodyInit, headers: { ...headers, "x-voice-consent": VOICE_CONSENT_VERSION } }));
          expect(res.status, `${url} ${JSON.stringify(headers)}`).toBe(403);
        }
      }
      expect(py.uploadMedia).not.toHaveBeenCalled();
      answer(u.id, 90);
      const ok = await testRoute(
        new NextRequest("https://x.test/api/voice/test", { method: "POST", body: webm() as BodyInit, headers: { "sec-fetch-site": "same-origin", origin: "https://simonsays.test" } }),
      );
      expect(ok.status).toBe(200);
    });

    it("off when voice recognition is switched off (VOICE_ID_ENABLED), like without a key", async () => {
      const u = await createTestUser("vo-test-flag");
      await enrolDirect(u.id, 29);
      envState.voiceOn = false;
      expect(await testMyVoice(u.id, webm(), instant)).toEqual({ ok: false, reason: "off" });
      expect(py.uploadMedia).not.toHaveBeenCalled();
    });

    it("a busy refusal (pyannote locked out today, or over the voice cap) does not use up a test", async () => {
      const u = await createTestUser("vo-test-busy");
      await enrolDirect(u.id, 37);
      const claims = () => countRows("voice_tests", "user_id", u.id);
      await adminClient().from("voice_alerts").insert({ day: new Date().toISOString().slice(0, 10), kind: "access" });
      expect(await testMyVoice(u.id, webm(), instant)).toEqual({ ok: false, reason: "busy" });
      expect(await claims()).toBe(0);
      await adminClient().from("voice_alerts").delete().gte("day", "2000-01-01");

      const NO_ORG = "00000000-0000-0000-0000-000000000000";
      const day = new Date().toISOString().slice(0, 10);
      const { data: was } = await adminClient().from("usage_daily").select("voice_usd").eq("org_id", NO_ORG).eq("day", day).maybeSingle();
      await adminClient().from("usage_daily").upsert({ org_id: NO_ORG, day, voice_usd: 1000, usd: 0 }, { onConflict: "org_id,day" });
      try {
        expect(await testMyVoice(u.id, webm(), instant)).toEqual({ ok: false, reason: "busy" });
        expect(await claims()).toBe(0);
      } finally {
        await adminClient().from("usage_daily").update({ voice_usd: Number(was?.voice_usd ?? 0) }).eq("org_id", NO_ORG).eq("day", day);
      }
      expect(py.uploadMedia).not.toHaveBeenCalled();

      // Once sent, a failure at pyannote still counts (a paid call was made).
      answer(u.id, 90);
      py.getJob.mockImplementation(async (id: string) => ({ id, status: "failed" }));
      expect(await testMyVoice(u.id, webm(), instant)).toEqual({ ok: false, reason: "failed" });
      expect(await claims()).toBe(1);
    });

    it("the cron's sweep deletes test notes older than two days, and keeps newer ones", async () => {
      const u = await createTestUser("vo-test-prune");
      const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
      const recent = new Date(Date.now() - 86_400_000).toISOString();
      await adminClient().from("voice_tests").insert([{ user_id: u.id, at: old }, { user_id: u.id, at: recent }]);
      expect(await pruneVoiceTests()).toBeGreaterThanOrEqual(1);
      const { data } = await adminClient().from("voice_tests").select("at").eq("user_id", u.id);
      expect(data!.map((r) => Date.parse(r.at as string))).toEqual([Date.parse(recent)]);
    });

    it("five tests a day; no price configured: nothing is sent (fail-safe)", async () => {
      const u = await createTestUser("vo-test-rate");
      await enrolDirect(u.id, 13);
      answer(u.id, 90);
      for (let i = 0; i < 5; i++) expect((await testMyVoice(u.id, webm(), instant)).ok).toBe(true);
      expect(await testMyVoice(u.id, webm(), instant)).toEqual({ ok: false, reason: "rate" });
      expect(py.startIdentify).toHaveBeenCalledTimes(5);

      const v = await createTestUser("vo-test-off");
      await enrolDirect(v.id, 17);
      envState.price = undefined;
      expect(await testMyVoice(v.id, webm(), instant)).toEqual({ ok: false, reason: "off" });
      expect(py.startIdentify).toHaveBeenCalledTimes(5);
    });
  });

  describe("identification", () => {
    it("no one enrolled in the förening: no job, no call, no cost", async () => {
      const lone = await createTestUser("vo-lone");
      const r = await createOrg(lone.db, "Tyst förening");
      if (!r.ok) throw new Error("org");
      const { meetingId } = await liveMeeting(r.id, lone.id);
      as(lone);
      expect((await upload(meetingId)).status).toBe(200);
      expect(scheduled).toHaveLength(0);
      expect(await countRows("audio_voice_jobs", "meeting_id", meetingId)).toBe(0);
    });

    it("switched off: no job even with someone enrolled", async () => {
      await enrolDirect(anna.id, 5);
      envState.voiceOn = false;
      const { meetingId } = await liveMeeting(orgId, simon.id);
      as(simon);
      expect((await upload(meetingId)).status).toBe(200);
      expect(await countRows("audio_voice_jobs", "meeting_id", meetingId)).toBe(0);
    });

    it("a chunk is sent by a signed URL with the members' voiceprints; the webhook re-fetches, aligns and names the line", async () => {
      await enrolDirect(anna.id, 5);
      await adminClient().from("voice_profiles").delete().eq("user_id", simon.id);
      const { meetingId, sessionId } = await liveMeeting(orgId, simon.id);
      const chunkStart = new Date(Date.now() - 40_000);
      as(simon);
      expect((await upload(meetingId, chunkStart)).status).toBe(200);
      const { data: job0 } = await adminClient().from("audio_voice_jobs").select("*").eq("meeting_id", meetingId).single();
      expect(job0).toMatchObject({ seq: 0, status: "queued" });
      await runScheduled();
      const after = (await adminClient().from("audio_voice_jobs").select("*").eq("meeting_id", meetingId).single()).data;
      expect(py.startIdentify, JSON.stringify(after)).toHaveBeenCalledTimes(1);
      const req = py.startIdentify.mock.calls[0][0];
      expect(req.voiceprints).toEqual([{ label: anna.id, voiceprint: fakePrint(5) }]);
      expect(req.url).toMatch(/\/storage\/v1\/object\/sign\/meeting-audio\//);
      expect(req.webhook).toContain("https://simonsays.test/api/webhooks/pyannote?");
      const { data: job1 } = await adminClient().from("audio_voice_jobs").select("*").eq("meeting_id", meetingId).single();
      // A 4 KB fictional chunk can't hold 30 s even at 16 kbit/s: pyannote's 20 s minimum is budgeted.
      expect(job1).toMatchObject({ status: "submitted", billed_seconds: 20 });
      const jobId = job1!.job_id as string;

      // A line Anna said 5–15 s into the chunk (the browser's clock), under a drifting label.
      await adminClient().from("segments").insert({
        meeting_id: meetingId, el_session_id: sessionId, segment_index: 0, run_index: 0, speaker: "speaker_1", text: "Jag tar budgeten",
        start_ms: 3_565_000, end_ms: 3_575_000, wall_start_at: new Date(chunkStart.getTime() + 5000).toISOString(),
      });

      // Forged or unknown calls never reach pyannote.
      expect((await webhook(meetingId, 0, jobId, "forged")).status).toBe(404);
      expect((await webhook(meetingId, 0, "id-someone-elses")).status).toBe(404);
      expect(py.getJob).not.toHaveBeenCalled();

      py.getJob.mockImplementation(async (id: string) => ({
        id,
        status: "succeeded",
        output: {
          identification: [{ speaker: anna.id, start: 4.5, end: 16, diarizationSpeaker: "SPEAKER_00", match: anna.id }],
          voiceprints: [{ speaker: "SPEAKER_00", match: anna.id, confidence: { [anna.id]: 91 } }],
        },
      }));
      const ok = await webhook(meetingId, 0, jobId);
      expect(ok.status).toBe(200);
      expect(py.getJob).toHaveBeenCalledWith(jobId);
      expect(await countRows("voice_turns", "meeting_id", meetingId)).toBe(1);
      // Applied once: the cron or a second webhook finds nothing to do.
      expect(await (await webhook(meetingId, 0, jobId)).json()).toMatchObject({ result: "stale" });
      expect(await countRows("voice_turns", "meeting_id", meetingId)).toBe(1);

      const view = await loadSpeakerView({ id: meetingId, org_id: orgId, current_el_session_id: sessionId });
      expect(view.speakers.find((s) => s.speakerLabel === "speaker_1")).toMatchObject({ displayName: "Anna Ek", needsConfirm: false, byVoice: true });

      // Booked in the shared ledger.
      const { data: usage } = await adminClient().from("usage_daily").select("voice_usd").eq("org_id", orgId);
      expect((usage ?? []).reduce((a, r) => a + Number(r.voice_usd), 0)).toBeGreaterThan(0);
    });

    it("a voice deleted while its job runs is never applied", async () => {
      await enrolDirect(anna.id, 5);
      const { meetingId } = await liveMeeting(orgId, simon.id);
      as(simon);
      await upload(meetingId);
      await runScheduled();
      const { data: job } = await adminClient().from("audio_voice_jobs").select("job_id").eq("meeting_id", meetingId).single();
      await anna.db.rpc("delete_my_voice_profile");
      py.getJob.mockImplementation(async (id: string) => ({
        id,
        status: "succeeded",
        output: {
          identification: [{ speaker: anna.id, start: 0, end: 10, diarizationSpeaker: "SPEAKER_00", match: anna.id }],
          voiceprints: [{ speaker: "SPEAKER_00", match: anna.id, confidence: { [anna.id]: 95 } }],
        },
      }));
      expect((await webhook(meetingId, 0, job!.job_id as string)).status).toBe(200);
      expect(await countRows("voice_turns", "meeting_id", meetingId)).toBe(0);
    });

    it("the cron collects what a lost webhook left, and over the daily cap nothing is sent", async () => {
      await enrolDirect(anna.id, 5);
      const { meetingId } = await liveMeeting(orgId, simon.id);
      as(simon);
      await upload(meetingId);
      await runScheduled();
      await adminClient().from("audio_voice_jobs").update({ leased_until: null }).eq("meeting_id", meetingId);
      py.getJob.mockImplementation(async (id: string) => ({ id, status: "succeeded", output: { identification: [], voiceprints: [] } }));
      const drained = await drainVoiceJobs();
      expect(drained.applied).toBeGreaterThanOrEqual(1);
      expect((await adminClient().from("audio_voice_jobs").select("status").eq("meeting_id", meetingId).single()).data!.status).toBe("done");

      // Over the cap: the next chunk is skipped, not sent.
      const day = new Date().toISOString().slice(0, 10);
      await adminClient().from("usage_daily").upsert({ org_id: "00000000-0000-0000-0000-000000000000", day, voice_usd: 1000, usd: 0 }, { onConflict: "org_id,day" });
      py.startIdentify.mockClear();
      await upload(meetingId);
      await runScheduled();
      expect(py.startIdentify).not.toHaveBeenCalled();
      expect((await adminClient().from("audio_voice_jobs").select("status").eq("meeting_id", meetingId).eq("seq", 1).single()).data!.status).toBe("skipped");
      await adminClient().from("usage_daily").update({ voice_usd: 0 }).eq("org_id", "00000000-0000-0000-0000-000000000000").eq("day", day);
    });

    it("no price configured: no job, no enrolment (fail-safe)", async () => {
      await enrolDirect(anna.id, 5);
      envState.price = undefined;
      const { meetingId } = await liveMeeting(orgId, simon.id);
      as(simon);
      expect((await upload(meetingId)).status).toBe(200);
      expect(await countRows("audio_voice_jobs", "meeting_id", meetingId)).toBe(0);
      expect(await enrolVoice(simon.id, webm(), VOICE_CONSENT_VERSION, { sleep: async () => {} })).toEqual({ ok: false, reason: "off" });
      expect(py.uploadMedia).not.toHaveBeenCalled();
    });

    it("a lying duration is budgeted by the bytes, not the claim", async () => {
      await enrolDirect(anna.id, 5);
      const { meetingId } = await liveMeeting(orgId, simon.id);
      as(simon);
      const res = await uploadRoute(
        new NextRequest(`https://x.test/api/meetings/${meetingId}/audio`, {
          method: "POST",
          body: webm() as BodyInit,
          headers: { "content-type": "audio/webm", "x-audio-chunk-id": randomUUID(), "x-audio-started-at": new Date(Date.now() - 700_000).toISOString(), "x-audio-duration-ms": "600000" },
        }),
        { params: Promise.resolve({ id: meetingId }) },
      );
      expect(res.status).toBe(200);
      await runScheduled();
      expect((await adminClient().from("audio_voice_jobs").select("billed_seconds").eq("meeting_id", meetingId).single()).data!.billed_seconds).toBe(20);
    });

    it("concurrent reservations never overshoot the voice cap", async () => {
      const { data: now } = await adminClient().rpc("voice_day_usd");
      const cap = Number(now ?? 0) + 1.0;
      const results = await Promise.all(
        Array.from({ length: 20 }, () => adminClient().rpc("reserve_voice_spend", { p_org_id: orgId, p_usd: 0.1, p_voice_cap: cap, p_global_cap: 1_000_000 })),
      );
      expect(results.every((r) => !r.error)).toBe(true);
      expect(results.filter((r) => r.data === true)).toHaveLength(10);
      expect(Number((await adminClient().rpc("voice_day_usd")).data)).toBeLessThanOrEqual(cap + 1e-9);
    });

    it("following the words books ElevenLabs' ledger (seconds, usd), never pyannote's voice cap, and never overshoots the daily caps", async () => {
      const NO_ORG = "00000000-0000-0000-0000-000000000000";
      const day = new Date().toISOString().slice(0, 10);
      const today = async () => {
        const { data } = await adminClient().from("usage_daily").select("org_id, seconds, usd, voice_usd").eq("day", day);
        const rows = data ?? [];
        const sum = (k: "seconds" | "usd" | "voice_usd") => rows.reduce((a, r) => a + Number(r[k]), 0);
        return { seconds: sum("seconds"), usd: sum("usd"), voice: sum("voice_usd") };
      };
      const { data: open } = await adminClient().from("el_sessions").select("max_seconds").is("closed_at", null).eq("kind", "live");
      const openSecs = (open ?? []).reduce((a, r) => a + Number(r.max_seconds), 0);
      const before = await today();
      const { data: was } = await adminClient().from("usage_daily").select("seconds, usd").eq("org_id", NO_ORG).eq("day", day).maybeSingle();
      try {
        // Room for exactly two sessions under the seconds cap.
        const results = await Promise.all(
          Array.from({ length: 6 }, () =>
            adminClient().rpc("reserve_follow_spend", { p_seconds: 35, p_usd: 0.0035, p_global_day_cap_secs: before.seconds + openSecs + 70, p_global_usd_cap: 1_000_000 }),
          ),
        );
        expect(results.every((r) => !r.error)).toBe(true);
        expect(results.filter((r) => r.data === true)).toHaveLength(2);
        const after = await today();
        expect(after.seconds - before.seconds).toBe(70);
        expect(after.usd - before.usd).toBeCloseTo(0.007, 6);
        expect(after.voice).toBeCloseTo(before.voice, 9);
        // The USD cap refuses too, and a nonsense request books nothing.
        const usdCap = after.usd + (openSecs / 35) * 0.0035 + 0.001;
        expect((await adminClient().rpc("reserve_follow_spend", { p_seconds: 35, p_usd: 0.0035, p_global_day_cap_secs: 1e12, p_global_usd_cap: usdCap })).data).toBe(false);
        expect((await adminClient().rpc("reserve_follow_spend", { p_seconds: 0, p_usd: 0, p_global_day_cap_secs: 1e12, p_global_usd_cap: 1e6 })).data).toBe(false);
        expect(await today()).toEqual(after);
        // Booked against no förening.
        const { data: mine } = await adminClient().from("usage_daily").select("seconds").eq("org_id", NO_ORG).eq("day", day).single();
        expect(Number(mine!.seconds)).toBeGreaterThanOrEqual(70);
      } finally {
        // Leave today's ledger as it was for the other tests.
        await adminClient().from("usage_daily").update({ seconds: was?.seconds ?? 0, usd: was?.usd ?? 0 }).eq("org_id", NO_ORG).eq("day", day);
      }
    });

    it("pyannote refusing us (402): the job fails quietly, labels stay, one alert, no more calls today", async () => {
      await enrolDirect(anna.id, 5);
      const { PyannoteError } = await import("@/lib/voice/pyannote");
      py.startIdentify.mockRejectedValueOnce(new PyannoteError("pyannote POST /identify: 402", 402));
      const { meetingId } = await liveMeeting(orgId, simon.id);
      as(simon);
      await upload(meetingId);
      await runScheduled();
      expect((await adminClient().from("audio_voice_jobs").select("status").eq("meeting_id", meetingId).eq("seq", 0).single()).data!.status).toBe("failed");
      expect(await countRows("voice_alerts", "kind", "access")).toBe(1);
      // The next chunk is not sent at all today, and no second alert.
      py.startIdentify.mockClear();
      await upload(meetingId);
      await runScheduled();
      expect(py.startIdentify).not.toHaveBeenCalled();
      expect((await adminClient().from("audio_voice_jobs").select("status").eq("meeting_id", meetingId).eq("seq", 1).single()).data!.status).toBe("skipped");
      expect(await countRows("voice_alerts", "kind", "access")).toBe(1);
      expect(await countRows("voice_turns", "meeting_id", meetingId)).toBe(0);
    });

    it("a voice name never comes from the e-mail address", async () => {
      const nameless = await createTestUser("vo-nameless");
      const { meetingId } = await liveMeeting(orgId, simon.id);
      const { data } = await adminClient().rpc("voice_names", { p_meeting_id: meetingId, p_user_ids: [nameless.id, anna.id] });
      const rows = data as { user_id: string; name: string | null }[];
      expect(rows.find((r) => r.user_id === nameless.id)?.name ?? null).toBeNull();
      expect(rows.find((r) => r.user_id === anna.id)?.name).toBe("Anna Ek");
    });
  });
});
