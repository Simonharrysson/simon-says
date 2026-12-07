import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonClient, countRows, createTestUser, hasLocalSupabase, seedMeeting, type TestUser } from "@/test/local-supabase";
import { createOrg, joinOrg } from "@/lib/db/orgs";

// Röster on the open model (0081, 0106): voice profiles, the per-line scoring of a meeting's audio
// and "Testa". Everything runs here, in this process, with the real speaker model: no call leaves a
// test. The voices are synthetic (macOS `say`, fixtures/voice); every id and byte is fictional.

const current = vi.hoisted(() => ({ db: null as SupabaseClient | null }));
const scheduled = vi.hoisted(() => [] as (() => unknown)[]);
const envState = vi.hoisted(() => ({ voiceOn: true, kill: false }));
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
  return { ...mod, getEnv: () => ({ ...base, GLOBAL_DAILY_USD: 1_000_000, VOICE_ID_ENABLED: envState.voiceOn, KILL_SWITCH: envState.kill }) };
});

const { POST: uploadRoute } = await import("@/app/api/meetings/[id]/audio/route");
const { POST: enrolRoute } = await import("@/app/api/voice/enrol/route");
const { POST: testRoute } = await import("@/app/api/voice/test/route");
const { pruneVoiceTests, testMyVoice } = await import("@/lib/voice/self-test");
const { drainVoiceJobs, scoreChunk, scoreReadyChunks } = await import("@/lib/voice/jobs");
const { enrolVoice } = await import("@/lib/voice/enrol");
const { loadSpeakerView } = await import("@/lib/names/speakers");
const { decrypt, encrypt } = await import("@/lib/crypto");
const { VOICE_CONSENT_VERSION, TEST_MAX_BYTES } = await import("@/lib/voice/consent");
const { decodeVoiceprint, encodeVoiceprint, VOICE_MODEL } = await import("@/lib/voice/score");
const { encodeWav } = await import("@/lib/voice/wav");
const { decodeWebmOpus } = await import("@/lib/voice/audio/decode");

const fixture = (name: string) => new Uint8Array(readFileSync(join(process.cwd(), "fixtures", "voice", name)));
// Synthetic voices: "Alva" (alva-10s.wav, and the first 12 s of chrome-chunk-0.webm), "Fred" (the
// chunk's last 3 s), "Daniel" (daniel-19s.wav).
const ALVA = fixture("alva-10s.wav");
const DANIEL = fixture("daniel-19s.wav");
const ALVA_SHORT = fixture("alva-3s.wav");
const CHUNK = fixture("chrome-chunk-0.webm");
const CHUNK_MS = 15_000;
let alvaClip: Uint8Array; // ~10 s of Alva from the meeting chunk, as the browser's WAV: another reading than the enrolment

/** The chunks of a meeting were saved this long ago (readiness is by the server's upload time). */
async function uploadedAgo(meetingId: string, ms: number) {
  const { error } = await adminClient().from("meeting_audio_chunks").update({ uploaded_at: new Date(Date.now() - ms).toISOString() }).eq("meeting_id", meetingId).not("uploaded_at", "is", null);
  if (error) throw new Error(error.message);
}

/** A voiceprint of the current model, made without the model (a fixed unit vector). */
const fakePrint = (seed: number) => {
  const v = new Float32Array(192).map((_, i) => Math.sin(i * seed + 1));
  const n = Math.hypot(...v);
  return encodeVoiceprint(v.map((x) => x / n));
};
const as = (user: TestUser | null) => {
  current.db = user ? user.db : anonClient();
};
const isPermissionDenied = (error: { message: string } | null) => Boolean(error && /permission denied/i.test(error.message));
const runScheduled = async () => {
  const jobs = scheduled.splice(0);
  for (const j of jobs) await j();
};

async function enrolDirect(userId: string, seed: number, model = VOICE_MODEL) {
  const voiceprint = model === VOICE_MODEL ? fakePrint(seed) : Buffer.from(Array.from({ length: 1000 }, (_, i) => (i * seed) % 251)).toString("base64");
  const { error } = await adminClient()
    .from("voice_profiles")
    .upsert({ user_id: userId, voiceprint_enc: encrypt(voiceprint), model, consent_at: new Date().toISOString(), consent_version: VOICE_CONSENT_VERSION });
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

function upload(meetingId: string, startedAt = new Date(Date.now() - CHUNK_MS), body: Uint8Array = CHUNK, chunkId: string = randomUUID()) {
  return uploadRoute(
    new NextRequest(`https://x.test/api/meetings/${meetingId}/audio`, {
      method: "POST",
      body: body as BodyInit,
      headers: { "content-type": "audio/webm", "x-audio-chunk-id": chunkId, "x-audio-started-at": startedAt.toISOString(), "x-audio-duration-ms": String(CHUNK_MS) },
    }),
    { params: Promise.resolve({ id: meetingId }) },
  );
}

function post(route: (r: NextRequest) => Promise<Response>, url: string, body: Uint8Array, headers: Record<string, string> = {}) {
  return route(new NextRequest(url, { method: "POST", body: body as BodyInit, headers: { "content-type": "audio/wav", ...headers } }));
}

describe.skipIf(!hasLocalSupabase)("Röster (0081, 0106)", () => {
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
    const pcm = (await decodeWebmOpus(CHUNK))!;
    alvaClip = encodeWav(pcm.subarray(1 * 16_000, 11 * 16_000));
  }, 60_000);

  beforeEach(async () => {
    // Each test starts with a fresh upload rate window (6 chunks a minute per user, 0079).
    await adminClient().from("meeting_audio_chunks").update({ created_at: new Date(Date.now() - 120_000).toISOString() }).gt("created_at", new Date(Date.now() - 120_000).toISOString());
    envState.voiceOn = true;
    envState.kill = false;
    scheduled.length = 0;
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
        ["voice_candidates_for", { p_meeting_id: randomUUID(), p_model: VOICE_MODEL }],
        ["voice_candidate_count_for", { p_meeting_id: randomUUID(), p_model: VOICE_MODEL }],
        ["apply_voice_lines", { p_meeting_id: randomUUID(), p_seq: 0, p_model: VOICE_MODEL, p_lines_seen: 0, p_final: false, p_turns: [] }],
        ["voice_candidates", { p_meeting_id: randomUUID() }],
        ["voice_names", { p_meeting_id: randomUUID(), p_user_ids: [simon.id] }],
        ["claim_voice_enrolment", { p_user_id: simon.id, p_max: 99 }],
        ["claim_voice_test", { p_user_id: simon.id, p_max: 99 }],
        ["reserve_follow_spend", { p_seconds: 35, p_usd: 0.01, p_global_day_cap_secs: 1_000_000, p_global_usd_cap: 1000 }],
      ] as const) {
        const { error } = await simon.db.rpc(fn, args);
        expect(error, fn).not.toBeNull();
      }
    });

    it("my_voice_profile_for tells only one's own state and whether it is of this model, never the voiceprint", async () => {
      await enrolDirect(simon.id, 3);
      await adminClient().from("voice_profiles").delete().eq("user_id", outsider.id);
      const { data: mine } = await simon.db.rpc("my_voice_profile_for", { p_model: VOICE_MODEL });
      expect(mine).toHaveLength(1);
      expect(Object.keys(mine![0]).sort()).toEqual(["consent_version", "created_at", "current", "enrolled"]);
      expect(mine![0]).toMatchObject({ enrolled: true, current: true, consent_version: VOICE_CONSENT_VERSION });
      const { data: theirs } = await outsider.db.rpc("my_voice_profile_for", { p_model: VOICE_MODEL });
      expect(theirs![0]).toMatchObject({ enrolled: false, current: false, created_at: null });
      // An old pyannote voiceprint: enrolled, but not current (Konto asks to record again).
      await enrolDirect(outsider.id, 3, "precision-2");
      const { data: stale } = await outsider.db.rpc("my_voice_profile_for", { p_model: VOICE_MODEL });
      expect(stale![0]).toMatchObject({ enrolled: true, current: false });
      await adminClient().from("voice_profiles").delete().eq("user_id", outsider.id);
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

    it("the förening sees how many have a voice of this model, never who; an outsider sees nothing", async () => {
      await enrolDirect(simon.id, 3);
      await enrolDirect(anna.id, 5);
      expect((await anna.db.rpc("org_voice_count_for", { p_org_id: orgId, p_model: VOICE_MODEL })).data).toBe(2);
      expect((await outsider.db.rpc("org_voice_count_for", { p_org_id: orgId, p_model: VOICE_MODEL })).data).toBeNull();
      // An old voiceprint is not counted: it matches nothing.
      await enrolDirect(simon.id, 3, "precision-2");
      expect((await anna.db.rpc("org_voice_count_for", { p_org_id: orgId, p_model: VOICE_MODEL })).data).toBe(1);
      await enrolDirect(simon.id, 3);
    });
  });

  describe("enrolment (the real model, in this process)", () => {
    it("stores only the encrypted voiceprint of this model; refuses an old consent, non-audio and silence", async () => {
      await adminClient().from("voice_profiles").delete().eq("user_id", outsider.id);
      await adminClient().from("voice_enrolments").delete().eq("user_id", outsider.id);
      as(outsider);
      const url = "https://x.test/api/voice/enrol";
      expect((await post(enrolRoute, url, ALVA, { "x-voice-consent": "1999-01-01" })).status).toBe(400);
      // A webm (the old upload) or anything that isn't 16 kHz mono WAV: 415.
      expect((await post(enrolRoute, url, CHUNK, { "x-voice-consent": VOICE_CONSENT_VERSION })).status).toBe(415);
      expect((await post(enrolRoute, url, new Uint8Array(500), { "x-voice-consent": VOICE_CONSENT_VERSION })).status).toBe(415);
      // Ten seconds of silence: too little voice, nothing stored and no attempt used.
      expect((await post(enrolRoute, url, encodeWav(new Float32Array(160_000)), { "x-voice-consent": VOICE_CONSENT_VERSION })).status).toBe(422);
      expect(await countRows("voice_enrolments", "user_id", outsider.id)).toBe(0);
      expect(await countRows("voice_profiles", "user_id", outsider.id)).toBe(0);

      const res = await post(enrolRoute, url, ALVA, { "x-voice-consent": VOICE_CONSENT_VERSION });
      expect(res.status).toBe(200);
      const { data: row } = await adminClient().from("voice_profiles").select("*").eq("user_id", outsider.id).single();
      expect(row!.model).toBe(VOICE_MODEL);
      expect(row!.consent_version).toBe(VOICE_CONSENT_VERSION);
      const print = decodeVoiceprint(decrypt(row!.voiceprint_enc as string));
      expect(print).toHaveLength(192);
      expect(row!.voiceprint_enc).not.toContain(encodeVoiceprint(print!).slice(0, 40));
      // An old voiceprint is overwritten by recording again.
      await enrolDirect(outsider.id, 9, "precision-2");
      expect((await enrolVoice(outsider.id, ALVA, VOICE_CONSENT_VERSION)).ok).toBe(true);
      expect((await adminClient().from("voice_profiles").select("model").eq("user_id", outsider.id).single()).data!.model).toBe(VOICE_MODEL);
    }, 60_000);

    it("five attempts an hour", async () => {
      const u = await createTestUser("vo-rate");
      for (let i = 0; i < 5; i++) expect((await enrolVoice(u.id, ALVA, VOICE_CONSENT_VERSION)).ok).toBe(true);
      expect(await enrolVoice(u.id, ALVA, VOICE_CONSENT_VERSION)).toEqual({ ok: false, reason: "rate" });
    }, 60_000);

    it("signed out: 401; the kill switch: off", async () => {
      as(null);
      expect((await post(enrolRoute, "https://x.test/api/voice/enrol", ALVA)).status).toBe(401);
      envState.kill = true;
      expect(await enrolVoice(outsider.id, ALVA, VOICE_CONSENT_VERSION)).toEqual({ ok: false, reason: "off" });
    });
  });

  describe("Testa: a short clip against one's own voiceprint only", () => {
    const url = "https://x.test/api/voice/test";

    it("signed out: 401; no voice yet or an old one: 409; not audio: 415; too big: 413", async () => {
      as(null);
      expect((await post(testRoute, url, alvaClip)).status).toBe(401);
      const fresh = await createTestUser("vo-test-none");
      as(fresh);
      expect((await post(testRoute, url, alvaClip)).status).toBe(409);
      await enrolDirect(fresh.id, 5, "precision-2");
      expect((await post(testRoute, url, alvaClip)).status).toBe(409);
      await enrolDirect(fresh.id, 5);
      expect((await post(testRoute, url, new Uint8Array(500))).status).toBe(415);
      expect((await post(testRoute, url, CHUNK)).status).toBe(415);
      expect((await post(testRoute, url, new Uint8Array(TEST_MAX_BYTES + 1))).status).toBe(413);
      expect(await countRows("voice_tests", "user_id", fresh.id)).toBe(0);
    });

    it("recognises one's own voice from another reading, not someone else's; keeps no clip and no result", async () => {
      const me = await createTestUser("vo-test-me");
      expect((await enrolVoice(me.id, ALVA, VOICE_CONSENT_VERSION)).ok).toBe(true);
      as(me);
      const res = await post(testRoute, url, alvaClip);
      expect(res.status).toBe(200);
      // Only the band and the score in steps of 10: never the exact number.
      const body = (await res.json()) as { outcome: string; confidence: number };
      expect(body.outcome).toBe("match");
      expect(body.confidence % 10).toBe(0);
      expect(body.confidence).toBeGreaterThanOrEqual(70);
      // Nothing of the clip or the answer is stored: only that a test was claimed (who, when).
      expect(await countRows("voice_turns", "user_id", me.id)).toBe(0);
      const { data: claims } = await adminClient().from("voice_tests").select("*").eq("user_id", me.id);
      expect(claims).toHaveLength(1);
      expect(Object.keys(claims![0]).sort()).toEqual(["at", "id", "user_id"]);

      // Someone else reading: not recognised.
      const other = await createTestUser("vo-test-other");
      expect((await enrolVoice(other.id, DANIEL, VOICE_CONSENT_VERSION)).ok).toBe(true);
      expect(await testMyVoice(other.id, alvaClip)).toMatchObject({ ok: true, outcome: "miss" });
      // Too little speech to judge: "short", and no test used up.
      const before = await countRows("voice_tests", "user_id", other.id);
      expect(await testMyVoice(other.id, ALVA_SHORT)).toEqual({ ok: true, outcome: "short" });
      expect(await countRows("voice_tests", "user_id", other.id)).toBe(before);
    }, 60_000);

    it("accepts the test and the enrolment from this site only (Sec-Fetch-Site / Origin)", async () => {
      const u = await createTestUser("vo-test-origin");
      await enrolDirect(u.id, 23);
      as(u);
      for (const [route, path] of [
        [testRoute, url],
        [enrolRoute, "https://x.test/api/voice/enrol"],
      ] as const) {
        for (const headers of [{ "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { origin: "https://evil.test" }] as Record<string, string>[]) {
          const res = await post(route, path, alvaClip, { ...headers, "x-voice-consent": VOICE_CONSENT_VERSION });
          expect(res.status, `${path} ${JSON.stringify(headers)}`).toBe(403);
        }
      }
      expect(await countRows("voice_tests", "user_id", u.id)).toBe(0);
      const ok = await post(testRoute, url, alvaClip, { "sec-fetch-site": "same-origin", origin: "https://simonsays.test" });
      expect(ok.status).toBe(200);
    }, 60_000);

    it("off with the kill switch", async () => {
      const u = await createTestUser("vo-test-flag");
      await enrolDirect(u.id, 29);
      envState.kill = true;
      expect(await testMyVoice(u.id, alvaClip)).toEqual({ ok: false, reason: "off" });
      expect(await countRows("voice_tests", "user_id", u.id)).toBe(0);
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

    it("five tests a day", async () => {
      const u = await createTestUser("vo-test-rate");
      await enrolDirect(u.id, 13);
      for (let i = 0; i < 5; i++) expect((await testMyVoice(u.id, alvaClip)).ok).toBe(true);
      expect(await testMyVoice(u.id, alvaClip)).toEqual({ ok: false, reason: "rate" });
    }, 60_000);
  });

  describe("identification, line by line", () => {
    it("no one enrolled in the förening (or only old voiceprints): no job", async () => {
      const lone = await createTestUser("vo-lone");
      const r = await createOrg(lone.db, "Tyst förening");
      if (!r.ok) throw new Error("org");
      const { meetingId } = await liveMeeting(r.id, lone.id);
      as(lone);
      expect((await upload(meetingId)).status).toBe(200);
      await enrolDirect(lone.id, 3, "precision-2");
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

    it("a chunk whose lines are in is scored right after the upload; each line gets the voice it matches", async () => {
      // Anna enrolled with the Alva voice; Simon (who records) has no voice.
      expect((await enrolVoice(anna.id, ALVA, VOICE_CONSENT_VERSION)).ok).toBe(true);
      await adminClient().from("voice_profiles").delete().eq("user_id", simon.id);
      const { meetingId, sessionId } = await liveMeeting(orgId, simon.id);
      // The chunk started two minutes ago: its lines have had their minute to come in.
      const chunkStart = new Date(Date.now() - 120_000);
      const line = (segment_index: number, speaker: string, fromS: number, toS: number) => ({
        meeting_id: meetingId, el_session_id: sessionId, segment_index, run_index: 0, speaker, text: "Påhittad rad",
        start_ms: 3_000_000 + fromS * 1000, end_ms: 3_000_000 + toS * 1000, wall_start_at: new Date(chunkStart.getTime() + fromS * 1000).toISOString(),
      });
      // 2–10 s: the Alva voice. 12.3–14.5 s: Fred. 14.8 s: a line too short to score.
      expect((await adminClient().from("segments").insert([line(0, "speaker_1", 2, 10), line(1, "speaker_2", 12.3, 14.5), line(2, "speaker_2", 14, 14.8)])).error).toBeNull();
      as(simon);
      expect((await upload(meetingId, chunkStart)).status).toBe(200);
      expect((await adminClient().from("audio_voice_jobs").select("*").eq("meeting_id", meetingId).single()).data).toMatchObject({ seq: 0, status: "queued" });
      // Saved just now: its lines may still be coming (the server's clock, not the browser's).
      expect(await scoreReadyChunks(meetingId)).toBe(0);
      await uploadedAgo(meetingId, 90_000);
      await runScheduled();

      const { data: job } = await adminClient().from("audio_voice_jobs").select("*").eq("meeting_id", meetingId).single();
      expect(job).toMatchObject({ status: "done", lines_seen: 2, final_at: null });
      const { data: turns } = await adminClient().from("voice_turns").select("*").eq("meeting_id", meetingId);
      expect(turns).toHaveLength(1);
      expect(turns![0]).toMatchObject({ user_id: anna.id, line_key: `${sessionId}:0:0` });
      expect(Number(turns![0].confidence)).toBeGreaterThanOrEqual(70);
      // The turn spans the line.
      expect(Date.parse(turns![0].start_at as string)).toBe(chunkStart.getTime() + 2000);
      expect(Date.parse(turns![0].end_at as string)).toBe(chunkStart.getTime() + 10_000);

      const view = await loadSpeakerView({ id: meetingId, org_id: orgId, current_el_session_id: sessionId });
      expect(view.speakers.find((s) => s.speakerLabel === "speaker_1")).toMatchObject({ displayName: "Anna Ek", needsConfirm: false, byVoice: true });
      expect(view.speakers.find((s) => s.speakerLabel === "speaker_2")?.displayName).not.toBe("Anna Ek");

      // Scoring again is harmless: the chunk's turns are replaced, never doubled.
      await adminClient().from("audio_voice_jobs").update({ leased_until: null }).eq("meeting_id", meetingId);
      expect(await scoreChunk(meetingId, 0, { status: "done" })).toBe("done");
      expect(await countRows("voice_turns", "meeting_id", meetingId)).toBe(1);

      // After the meeting: a line that came late is scored by the cron's late-lines pass, once.
      await adminClient().from("segments").insert(line(3, "speaker_3", 1, 11));
      await adminClient().from("meetings").update({ status: "done", ended_at: new Date(Date.now() - 5 * 60_000).toISOString() }).eq("id", meetingId);
      expect((await drainVoiceJobs()).rescored).toBeGreaterThanOrEqual(1);
      expect(await countRows("voice_turns", "meeting_id", meetingId)).toBe(2);
      const { data: final } = await adminClient().from("audio_voice_jobs").select("lines_seen, final_at").eq("meeting_id", meetingId).single();
      expect(final!.lines_seen).toBe(3);
      expect(final!.final_at).not.toBeNull();
      // A first-run write that arrives after the after-meeting pass is older: it is refused.
      const late = await adminClient().rpc("apply_voice_lines", { p_meeting_id: meetingId, p_seq: 0, p_model: VOICE_MODEL, p_lines_seen: 0, p_final: false, p_turns: [] });
      expect(late.data).toBe(false);
      expect(await countRows("voice_turns", "meeting_id", meetingId)).toBe(2);
      // The same through the pipeline: skipped (not failed), and the lease handed back.
      expect(await scoreChunk(meetingId, 0, { status: "done" })).toBe("skipped");
      expect((await adminClient().from("audio_voice_jobs").select("status, leased_until").eq("meeting_id", meetingId).single()).data).toMatchObject({ status: "done", leased_until: null });
    }, 120_000);

    it("a chunk that keeps failing is given up after its tries; out of time, a chunk is handed back untouched", async () => {
      await enrolDirect(anna.id, 5);
      const { meetingId, sessionId } = await liveMeeting(orgId, simon.id);
      const start = new Date(Date.now() - 120_000);
      // Not Opus inside (EBML magic, then filler): every run fails to decode it.
      const junk = new Uint8Array(4096);
      junk.set([0x1a, 0x45, 0xdf, 0xa3]);
      for (let i = 4; i < junk.length; i++) junk[i] = i % 251;
      as(simon);
      expect((await upload(meetingId, start, junk)).status).toBe(200);
      await adminClient().from("segments").insert({
        meeting_id: meetingId, el_session_id: sessionId, segment_index: 0, run_index: 0, speaker: "speaker_1", text: "Påhittad rad",
        start_ms: 1000, end_ms: 4000, wall_start_at: new Date(start.getTime() + 1000).toISOString(),
      });
      await uploadedAgo(meetingId, 90_000);
      const job = () => adminClient().from("audio_voice_jobs").select("status, attempts, leased_until").eq("meeting_id", meetingId).single();
      expect(await scoreChunk(meetingId, 0)).toBe("retry");
      expect((await job()).data).toMatchObject({ status: "queued", attempts: 1 });
      // A run that died mid-way (a timeout, out of memory) left its lease and its counted try.
      await adminClient().from("audio_voice_jobs").update({ leased_until: new Date(Date.now() - 1000).toISOString(), attempts: 3 }).eq("meeting_id", meetingId);
      expect(await scoreChunk(meetingId, 0)).toBe("busy");
      expect((await job()).data!.status).toBe("failed");
      // The cron gives such jobs their final state on its own too, without running them.
      await adminClient().from("audio_voice_jobs").update({ status: "queued", attempts: 3, leased_until: null }).eq("meeting_id", meetingId);
      await drainVoiceJobs();
      expect((await job()).data!.status).toBe("failed");

      // A good chunk, out of time between lines: handed back, the try not counted, nothing written.
      const { meetingId: m2, sessionId: s2 } = await liveMeeting(orgId, simon.id);
      expect((await upload(m2, start)).status).toBe(200);
      await adminClient().from("segments").insert({
        meeting_id: m2, el_session_id: s2, segment_index: 0, run_index: 0, speaker: "speaker_1", text: "Påhittad rad",
        start_ms: 1000, end_ms: 5000, wall_start_at: new Date(start.getTime() + 1000).toISOString(),
      });
      await uploadedAgo(m2, 90_000);
      expect(await scoreChunk(m2, 0, { deadline: Date.now() - 1 })).toBe("retry");
      const { data: back } = await adminClient().from("audio_voice_jobs").select("status, attempts, leased_until, lines_seen").eq("meeting_id", m2).single();
      expect(back).toMatchObject({ status: "queued", attempts: 0, leased_until: null, lines_seen: null });
    }, 60_000);

    it("a retried upload of a chunk already saved is still queued", async () => {
      await enrolDirect(anna.id, 5);
      const { meetingId } = await liveMeeting(orgId, simon.id);
      as(simon);
      const id = randomUUID();
      expect((await upload(meetingId, undefined, CHUNK, id)).status).toBe(200);
      // The first try saved the file but never queued it (the function died in between).
      await adminClient().from("audio_voice_jobs").delete().eq("meeting_id", meetingId);
      expect((await upload(meetingId, undefined, CHUNK, id)).status).toBe(200);
      expect(await countRows("audio_voice_jobs", "meeting_id", meetingId)).toBe(1);
    });

    it("a chunk whose lines may still be coming waits for the cron", async () => {
      await enrolDirect(anna.id, 5);
      const { meetingId } = await liveMeeting(orgId, simon.id);
      as(simon);
      expect((await upload(meetingId)).status).toBe(200);
      await runScheduled();
      expect((await adminClient().from("audio_voice_jobs").select("status").eq("meeting_id", meetingId).single()).data!.status).toBe("queued");
    });

    it("only voices of this model, only of people who still have one", async () => {
      await enrolDirect(anna.id, 5);
      await enrolDirect(simon.id, 3, "precision-2");
      const { meetingId } = await liveMeeting(orgId, simon.id);
      const { data: cands } = await adminClient().rpc("voice_candidates_for", { p_meeting_id: meetingId, p_model: VOICE_MODEL });
      expect((cands as { user_id: string }[]).map((c) => c.user_id)).toEqual([anna.id]);
      expect((await adminClient().rpc("voice_candidate_count_for", { p_meeting_id: meetingId, p_model: VOICE_MODEL })).data).toBe(1);
      // An app from before 0106 (a rollback) reads the old function: only pyannote's own prints,
      // never one of the new model.
      const { data: old } = await adminClient().rpc("voice_candidates", { p_meeting_id: meetingId });
      expect((old as { user_id: string }[]).map((c) => c.user_id)).toEqual([simon.id]);

      // A result about an old voiceprint, a deleted voice or under 50 % is never stored.
      as(simon);
      expect((await upload(meetingId)).status).toBe(200);
      expect((await adminClient().from("audio_voice_jobs").select("status").eq("meeting_id", meetingId).eq("seq", 0).single()).data!.status).toBe("queued");
      const at = (s: number) => new Date(Date.now() + s * 1000).toISOString();
      const turns = [
        { turn: 0, user_id: anna.id, start_at: at(0), end_at: at(4), confidence: 88 },
        { turn: 1, user_id: simon.id, start_at: at(4), end_at: at(8), confidence: 90 },
        { turn: 2, user_id: anna.id, start_at: at(8), end_at: at(10), confidence: 40 },
      ];
      const apply = () => adminClient().rpc("apply_voice_lines", { p_meeting_id: meetingId, p_seq: 0, p_model: VOICE_MODEL, p_lines_seen: 3, p_final: false, p_turns: turns });
      expect((await apply()).data).toBe(true);
      const { data: kept } = await adminClient().from("voice_turns").select("user_id, confidence").eq("meeting_id", meetingId);
      expect(kept).toEqual([{ user_id: anna.id, confidence: 88 }]);
      await anna.db.rpc("delete_my_voice_profile");
      expect((await apply()).data).toBe(true);
      expect(await countRows("voice_turns", "meeting_id", meetingId)).toBe(0);
      // A job that was given up takes no result.
      await adminClient().from("audio_voice_jobs").update({ status: "failed" }).eq("meeting_id", meetingId);
      expect((await apply()).data).toBe(false);
      await enrolDirect(simon.id, 3);
    });

    it("following the words books ElevenLabs' ledger (seconds, usd) and never overshoots the daily caps", async () => {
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
