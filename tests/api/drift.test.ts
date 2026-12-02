import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { adminClient, anonClient, createTestUser, hasLocalSupabase, seedMeeting, type TestUser } from "@/test/local-supabase";
import { createOrg } from "@/lib/db/orgs";

// Drift guard (0088): lines heard in a language nobody spoke are queued, re-heard from the saved
// audio in the meeting's language and replaced, the original kept. ElevenLabs' batch model is
// mocked: no paid call leaves a test. Every line, id and byte here is fictional.

const current = vi.hoisted(() => ({ db: null as SupabaseClient | null }));
const envState = vi.hoisted(() => ({ on: true, driftCap: 1000 }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => current.db }));
vi.mock("@/lib/supabase/admin", async () => ({ supabaseAdmin: (await import("@/test/local-supabase")).adminClient }));
vi.mock("@/lib/env", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/env")>();
  const { testEnv } = await import("@/test/env");
  const base = mod.parseEnv({ ...testEnv });
  // The shared test database holds other tests' spend: only the drift cap is under test here.
  return { ...mod, getEnv: () => ({ ...base, GLOBAL_DAILY_USD: 1_000_000, DRIFT_FIX_ENABLED: envState.on, DRIFT_DAILY_USD: envState.driftCap }) };
});
const batch = vi.hoisted(() => ({
  transcribeBatch: vi.fn(async (_audio: Blob, _lang: string) => ({ languageCode: "swe", words: [] as { text: string; start: number; end: number; type?: string }[] })),
}));
vi.mock("@/lib/elevenlabs/batch", async (importOriginal) => ({ ...(await importOriginal<object>()), ...batch }));

const { queueDrift, repairDrift, drainDrift, heldDriftSegments, MAX_FIXES_PER_MEETING, DRIFT_HOLD_MS } = await import("@/lib/segments/drift-fix");
const { batchUsd } = await import("@/lib/elevenlabs/batch");
const { GET: correctionsRoute } = await import("@/app/api/meetings/[id]/corrections/route");

const HINDI = "हम बजट पर बात करेंगे";
const isPermissionDenied = (error: { message: string } | null) => Boolean(error && /permission denied/i.test(error.message));

describe.skipIf(!hasLocalSupabase)("Drift guard (0088)", () => {
  let simon: TestUser;
  let outsider: TestUser;
  let orgId: string;

  beforeAll(async () => {
    [simon, outsider] = await Promise.all([createTestUser("dr-simon"), createTestUser("dr-out")]);
    const r = await createOrg(simon.db, "Driftföreningen");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
  });

  beforeEach(() => {
    envState.on = true;
    envState.driftCap = 1000;
    batch.transcribeBatch.mockClear();
  });

  /** A live meeting with Swedish lines, then one drifted line said at `at` (browser clock). */
  async function meetingWithDrift(at: number) {
    const { meetingId, sessionId } = await seedMeeting(orgId, simon.id, "live");
    const line = (i: number, text: string, lang: string, wall: number) => ({
      meeting_id: meetingId,
      el_session_id: sessionId,
      segment_index: i,
      run_index: 0,
      speaker: "speaker_0",
      text,
      start_ms: i * 4000,
      end_ms: i * 4000 + 3000,
      lang,
      wall_start_at: new Date(wall).toISOString(),
    });
    const rows = [
      line(0, "Hej allihop och välkomna till styrelsemötet.", "swe", at - 8000),
      line(1, "Vi har åtta tusen kronor kvar till hackathonet.", "swe", at - 4000),
      line(2, HINDI, "hin", at),
    ];
    const { error } = await adminClient().from("segments").insert(rows);
    if (error) throw new Error(error.message);
    const posted = rows.map((r) => ({ elSessionId: sessionId, segmentIndex: r.segment_index, runIndex: 0, text: r.text, lang: r.lang }));
    return { meetingId, sessionId, posted };
  }

  /** A saved, uploaded audio chunk starting at `startedAt` (fictional bytes). */
  async function savedChunk(meetingId: string, seq: number, startedAt: number, durationMs = 30_000) {
    const bytes = new Uint8Array(4096);
    bytes.set([0x1a, 0x45, 0xdf, 0xa3]);
    const { error: se } = await adminClient().storage.from("meeting-audio").upload(`${orgId}/${meetingId}/${seq}.webm`, bytes, { contentType: "audio/webm", upsert: true });
    if (se) throw new Error(se.message);
    const { error } = await adminClient().from("meeting_audio_chunks").insert({
      meeting_id: meetingId,
      org_id: orgId,
      seq,
      chunk_id: randomUUID(),
      uploaded_by: simon.id,
      started_at: new Date(startedAt).toISOString(),
      duration_ms: durationMs,
      bytes: bytes.length,
      uploaded_at: new Date().toISOString(),
    });
    if (error) throw new Error(error.message);
  }

  async function fixRow(sessionId: string, segmentIndex: number) {
    const { data } = await adminClient().from("drift_fixes").select("*").eq("el_session_id", sessionId).eq("segment_index", segmentIndex).maybeSingle();
    return data as Record<string, unknown> | null;
  }

  it("queues only the drifted line, keeping what it said", async () => {
    const { meetingId, sessionId, posted } = await meetingWithDrift(Date.now());
    expect(await queueDrift(meetingId, posted)).toBe(1);
    expect(await fixRow(sessionId, 2)).toMatchObject({ status: "pending", reason: "script", original_text: HINDI, detected_lang: "hin" });
    expect(await fixRow(sessionId, 0)).toBeNull();
    // Posting the batch again queues nothing new.
    await queueDrift(meetingId, posted);
    const { count } = await adminClient().from("drift_fixes").select("*", { count: "exact", head: true }).eq("meeting_id", meetingId);
    expect(count).toBe(1);
  });

  it("waits for the audio, then re-hears it in the meeting's language and replaces the line", async () => {
    const at = Date.now() - 20_000;
    const { meetingId, sessionId, posted } = await meetingWithDrift(at);
    await queueDrift(meetingId, posted);

    // No audio saved yet: nothing is called, the line waits.
    expect(await repairDrift(meetingId)).toMatchObject({ waiting: 1, fixed: 0 });
    expect(batch.transcribeBatch).not.toHaveBeenCalled();

    const chunkStart = at - 10_000;
    await savedChunk(meetingId, 0, chunkStart);
    batch.transcribeBatch.mockResolvedValueOnce({
      languageCode: "swe",
      words: [
        { text: "Vi", start: 4.0, end: 4.2, type: "word" },
        { text: " ", start: 4.2, end: 4.3, type: "spacing" },
        { text: "har", start: 4.3, end: 4.6, type: "word" },
        { text: "Vi", start: 10.1, end: 10.3, type: "word" },
        { text: "pratar", start: 10.4, end: 10.9, type: "word" },
        { text: "om", start: 11.0, end: 11.2, type: "word" },
        { text: "budgeten.", start: 11.3, end: 12.0, type: "word" },
        { text: "Nästa", start: 20.0, end: 20.4, type: "word" },
      ],
    });
    expect(await repairDrift(meetingId)).toMatchObject({ fixed: 1 });
    // Forced to the meeting's dominant language (its Swedish lines), never auto.
    expect(batch.transcribeBatch).toHaveBeenCalledTimes(1);
    expect(batch.transcribeBatch.mock.calls[0][1]).toBe("sv");

    const { data: seg } = await adminClient().from("segments").select("text, corrected_at").eq("el_session_id", sessionId).eq("segment_index", 2).single();
    expect(seg!.text).toBe("Vi pratar om budgeten.");
    expect(seg!.corrected_at).not.toBeNull();
    // The original is kept for undo; the cost is in the ledger.
    expect(await fixRow(sessionId, 2)).toMatchObject({ status: "fixed", original_text: HINDI, new_text: "Vi pratar om budgeten.", forced_lang: "sv" });
    expect(Number((await fixRow(sessionId, 2))!.usd)).toBeGreaterThan(0);
    const { data: usage } = await adminClient().from("usage_daily").select("drift_usd").eq("org_id", orgId);
    expect((usage ?? []).reduce((s, u) => s + Number(u.drift_usd), 0)).toBeGreaterThan(0);

    // Done once: a second pass calls nothing.
    await repairDrift(meetingId);
    expect(batch.transcribeBatch).toHaveBeenCalledTimes(1);
  });

  it("keeps the line when nothing better is heard, and never overwrites a line that changed", async () => {
    const at = Date.now() - 20_000;
    const a = await meetingWithDrift(at);
    await queueDrift(a.meetingId, a.posted);
    await savedChunk(a.meetingId, 0, at - 10_000);
    expect(await repairDrift(a.meetingId)).toMatchObject({ kept: 1 });
    expect((await adminClient().from("segments").select("text").eq("el_session_id", a.sessionId).eq("segment_index", 2).single()).data!.text).toBe(HINDI);

    batch.transcribeBatch.mockClear();
    const b = await meetingWithDrift(at);
    await queueDrift(b.meetingId, b.posted);
    await savedChunk(b.meetingId, 0, at - 10_000);
    await adminClient().from("segments").update({ text: "Ändrad rad" }).eq("el_session_id", b.sessionId).eq("segment_index", 2);
    expect(await repairDrift(b.meetingId)).toMatchObject({ skipped: 1 });
    expect(batch.transcribeBatch).not.toHaveBeenCalled();
  });

  it("over the drift guard's daily cap: nothing is called, the line stays", async () => {
    envState.driftCap = 0;
    const at = Date.now() - 20_000;
    const { meetingId, sessionId, posted } = await meetingWithDrift(at);
    await queueDrift(meetingId, posted);
    await savedChunk(meetingId, 0, at - 10_000);
    expect(await repairDrift(meetingId)).toMatchObject({ skipped: 1 });
    expect(batch.transcribeBatch).not.toHaveBeenCalled();
    expect((await fixRow(sessionId, 2))!.status).toBe("skipped");
  });

  it("switched off: nothing is called", async () => {
    envState.on = false;
    const at = Date.now() - 20_000;
    const { meetingId, posted } = await meetingWithDrift(at);
    await queueDrift(meetingId, posted);
    await savedChunk(meetingId, 0, at - 10_000);
    expect(await repairDrift(meetingId)).toMatchObject({ fixed: 0, kept: 0, skipped: 0 });
    expect(batch.transcribeBatch).not.toHaveBeenCalled();
  });

  it(`at most ${MAX_FIXES_PER_MEETING} lines a meeting are queued`, async () => {
    const { meetingId, sessionId } = await seedMeeting(orgId, simon.id, "live");
    const n = MAX_FIXES_PER_MEETING + 5;
    const rows = Array.from({ length: n }, (_, i) => ({
      meeting_id: meetingId,
      el_session_id: sessionId,
      segment_index: i,
      run_index: 0,
      speaker: "speaker_0",
      text: `${HINDI} ${i}`,
      start_ms: i * 1000,
      end_ms: i * 1000 + 900,
      lang: "hin",
    }));
    expect((await adminClient().from("segments").insert(rows)).error).toBeNull();
    const posted = rows.map((r) => ({ elSessionId: sessionId, segmentIndex: r.segment_index, runIndex: 0, text: r.text, lang: r.lang }));
    expect(await queueDrift(meetingId, posted)).toBe(MAX_FIXES_PER_MEETING);
    expect(await queueDrift(meetingId, posted)).toBe(0);
  });

  it("bills a chunk by its real length; an oversized chunk is skipped without a call", async () => {
    const at = Date.now() - 20_000;
    const a = await meetingWithDrift(at);
    await queueDrift(a.meetingId, a.posted);
    await savedChunk(a.meetingId, 0, at - 10_000, 50_000);
    await repairDrift(a.meetingId);
    expect(batch.transcribeBatch).toHaveBeenCalledTimes(1);
    expect(Number((await fixRow(a.sessionId, 2))!.usd)).toBeCloseTo(batchUsd(50), 6);

    batch.transcribeBatch.mockClear();
    const b = await meetingWithDrift(at);
    await queueDrift(b.meetingId, b.posted);
    await savedChunk(b.meetingId, 0, at - 10_000, 5 * 60_000);
    expect(await repairDrift(b.meetingId)).toMatchObject({ skipped: 1 });
    expect(batch.transcribeBatch).not.toHaveBeenCalled();
  });

  it("an expired lease on its last attempt fails; it is never paid for again", async () => {
    const at = Date.now() - 20_000;
    const { meetingId, sessionId, posted } = await meetingWithDrift(at);
    await queueDrift(meetingId, posted);
    await savedChunk(meetingId, 0, at - 10_000);
    await adminClient()
      .from("drift_fixes")
      .update({ status: "working", attempts: 3, claimed_at: new Date(Date.now() - 10 * 60_000).toISOString() })
      .eq("el_session_id", sessionId)
      .eq("segment_index", 2);
    await repairDrift(meetingId);
    expect(batch.transcribeBatch).not.toHaveBeenCalled();
    expect((await fixRow(sessionId, 2))!.status).toBe("failed");
    await repairDrift(meetingId);
    expect(batch.transcribeBatch).not.toHaveBeenCalled();
  });

  it("two drifted lines in one chunk: the chunk is re-heard (and paid) once", async () => {
    const at = Date.now() - 20_000;
    const { meetingId, sessionId, posted } = await meetingWithDrift(at);
    const extra = { meeting_id: meetingId, el_session_id: sessionId, segment_index: 3, run_index: 0, speaker: "speaker_1", text: "我们讨论预算和场地", start_ms: 12_000, end_ms: 14_000, lang: "zho", wall_start_at: new Date(at + 4000).toISOString() };
    expect((await adminClient().from("segments").insert(extra)).error).toBeNull();
    await queueDrift(meetingId, [...posted, { elSessionId: sessionId, segmentIndex: 3, runIndex: 0, text: extra.text, lang: "zho" }]);
    await savedChunk(meetingId, 0, at - 10_000);
    batch.transcribeBatch.mockResolvedValueOnce({
      languageCode: "swe",
      words: [
        { text: "Budgeten.", start: 10.5, end: 11.0, type: "word" },
        { text: "Och", start: 14.2, end: 14.5, type: "word" },
        { text: "lokalen.", start: 14.6, end: 15.2, type: "word" },
      ],
    });
    expect(await repairDrift(meetingId)).toMatchObject({ fixed: 2 });
    expect(batch.transcribeBatch).toHaveBeenCalledTimes(1);
    expect(Number((await fixRow(sessionId, 2))!.usd) + Number((await fixRow(sessionId, 3))!.usd)).toBeCloseTo(batchUsd(30), 6);
    expect((await fixRow(sessionId, 3))!.new_text).toBe("Och lokalen.");
  });

  it("the Doc transcript waits for a queued line for about two minutes, not longer", async () => {
    const { meetingId, sessionId, posted } = await meetingWithDrift(Date.now());
    await queueDrift(meetingId, posted);
    expect([...(await heldDriftSegments(meetingId))]).toEqual([`${sessionId}:2`]);
    expect((await heldDriftSegments(meetingId, new Date(Date.now() + DRIFT_HOLD_MS + 1000))).size).toBe(0);
  });

  it("the cron's drain stops starting meetings once its time budget is spent", async () => {
    const at = Date.now() - 20_000;
    const { meetingId, sessionId, posted } = await meetingWithDrift(at);
    await queueDrift(meetingId, posted);
    await savedChunk(meetingId, 0, at - 10_000);
    await drainDrift({ budgetMs: -1 });
    expect(batch.transcribeBatch).not.toHaveBeenCalled();
    expect((await fixRow(sessionId, 2))!.status).toBe("pending");
  });

  it("members read the corrections; an outsider gets none, and nobody reads drift_fixes", async () => {
    const at = Date.now() - 20_000;
    const { meetingId, sessionId, posted } = await meetingWithDrift(at);
    await queueDrift(meetingId, posted);
    await savedChunk(meetingId, 0, at - 10_000);
    batch.transcribeBatch.mockResolvedValueOnce({ languageCode: "swe", words: [{ text: "Budgeten.", start: 10.5, end: 11.0, type: "word" }] });
    await repairDrift(meetingId);

    const read = async (user: TestUser | null) => {
      current.db = user ? user.db : anonClient();
      const res = await correctionsRoute(new NextRequest(`https://x.test/api/meetings/${meetingId}/corrections`), { params: Promise.resolve({ id: meetingId }) });
      return { status: res.status, body: (await res.json()) as { corrections?: unknown[] } };
    };
    const mine = await read(simon);
    expect(mine.status).toBe(200);
    expect(mine.body.corrections).toEqual([{ elSessionId: sessionId, segmentIndex: 2, runIndex: 0, text: "Budgeten." }]);
    // An outsider never sees the meeting (RLS): a 404, no lines.
    const theirs = await read(outsider);
    expect(theirs.status).toBe(404);
    expect(theirs.body.corrections).toBeUndefined();
    expect((await read(null)).status).toBe(401);

    // Lines stay server-only (0019): no user reads segments or drift_fixes directly.
    for (const db of [simon.db, anonClient()]) {
      const { error: se } = await db.from("segments").select("text").eq("meeting_id", meetingId).limit(1);
      expect(isPermissionDenied(se), se?.message).toBe(true);
      const { error } = await db.from("drift_fixes").select("*").limit(1);
      expect(isPermissionDenied(error), error?.message).toBe(true);
    }
    const { error } = await simon.db.rpc("reserve_drift_spend", { p_org_id: orgId, p_usd: 1, p_drift_cap: 1000, p_global_cap: 1000 });
    expect(error).not.toBeNull();
  });
});
