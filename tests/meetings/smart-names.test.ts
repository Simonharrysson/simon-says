import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import type { SegmentRead, SpeakerRead } from "@/lib/meetings/tick";

// Smart names (0098, lib/names/smart.ts): a clear self-introduction names its label for certain;
// being addressed is only a suggestion, never in the notes, transcript, Närvarande or Taltid until
// confirmed. Fictional people only.

vi.mock("@/lib/env", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/env")>();
  const { testEnv } = await import("@/test/env");
  const base = mod.parseEnv({
    ...testEnv,
    SUPABASE_URL: process.env.LOCAL_SUPABASE_API_URL ?? "http://127.0.0.1:54321",
    SUPABASE_ANON_KEY: process.env.LOCAL_SUPABASE_ANON_KEY ?? "anon",
    SUPABASE_SERVICE_ROLE_KEY: process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY ?? "service",
  });
  return { ...mod, getEnv: () => base };
});

const tick = await import("@/lib/meetings/tick");
const { applySmartNames, loadCandidates, loadSuggestions } = await import("@/lib/names/smart");
const { createOrg } = await import("@/lib/db/orgs");
const { namedMeetingCount, NUDGE_MEETINGS } = await import("@/lib/voice/nudge");
const { runNameRound } = await import("@/lib/names/round");
const { ingestSegments } = await import("@/lib/segments/ingest");

const seg = (over: Partial<SegmentRead>): SegmentRead => ({
  el_session_id: "sess-a",
  segment_index: 0,
  run_index: 0,
  speaker: "speaker_0",
  text: "hej",
  start_ms: 0,
  end_ms: 1000,
  tick_no: 1,
  transcript_written_at: null,
  ...over,
});

describe("a suggestion is never a fact (pure)", () => {
  const sessions = [{ id: "sess-a", started_at: "2026-12-04T10:00:00Z" }];
  const segs = [
    seg({ segment_index: 0, speaker: "speaker_0", text: "Magnus, du tar det?", start_ms: 0, end_ms: 2000 }),
    seg({ segment_index: 1, speaker: "speaker_1", text: "Absolut.", start_ms: 3000, end_ms: 4000 }),
  ];
  const suggested: SpeakerRead[] = [
    { el_session_id: "sess-a", speaker_label: "speaker_1", display_name: "speaker_1", suggested_name: "Magnus Ek", suggested_person_id: "p-magnus" },
  ];
  it("not in Claude's speaker names, the transcript, Närvarande or Taltid", () => {
    expect(tick.buildTranscript(segs, sessions, suggested).speakerNames).toEqual({});
    expect(tick.transcriptLines(segs, sessions, suggested).map((l) => l.speaker)).toEqual(["S1-speaker_0", "S1-speaker_1"]);
    expect(tick.spokenLines(segs, sessions, suggested).every((l) => !l.named && !l.certain)).toBe(true);
    expect(tick.attendeesText(suggested, segs, sessions)).toBe("");
  });
  it("a self-introduction is: in the names, the transcript, Närvarande, and certain for Taltid", () => {
    const intro: SpeakerRead[] = [{ el_session_id: "sess-a", speaker_label: "speaker_1", display_name: "Miguel Ruiz", named_by: "intro" }];
    expect(tick.buildTranscript(segs, sessions, intro).speakerNames).toEqual({ "S1-speaker_1": "Miguel Ruiz" });
    expect(tick.spokenLines(segs, sessions, intro)[1]).toMatchObject({ speaker: "Miguel Ruiz", named: true, certain: true });
    expect(tick.attendeesText(intro, segs, sessions)).toBe("Miguel Ruiz");
  });
});

describe.skipIf(!hasLocalSupabase)("applySmartNames (0098)", () => {
  let owner: TestUser;
  let orgId: string;
  let otherOrgId: string;
  const db = () => adminClient();

  beforeAll(async () => {
    owner = await createTestUser("smart");
    const a = await createOrg(owner.db, "Roddklubben");
    const b = await createOrg(owner.db, "Schackklubben");
    if (!a.ok || !b.ok) throw new Error("org");
    orgId = a.id;
    otherOrgId = b.id;
    await db().from("people").insert([{ org_id: orgId, name: "Magnus Ek" }]);
    // Another förening's person: never a candidate here.
    await db().from("people").insert([{ org_id: otherOrgId, name: "Zelda Zorn" }]);
  });

  async function meeting(org = orgId) {
    const id = randomUUID();
    const { error } = await db().from("meetings").insert({
      id,
      org_id: org,
      started_by: owner.id,
      doc_id: `doc-${id}`,
      notes_tab_id: "t.notes",
      transcript_tab_id: "t.transcript",
      status: "live",
      consent_confirmed_at: new Date().toISOString(),
    });
    if (error) throw new Error(error.message);
    const sessionId = `el-${randomUUID()}`;
    const { error: se } = await db()
      .from("el_sessions")
      .insert({ id: sessionId, meeting_id: id, max_seconds: 3600, started_at: new Date().toISOString(), name_round_at: new Date().toISOString() });
    if (se) throw new Error(se.message);
    return { id, sessionId };
  }
  const rows = async (id: string) =>
    ((await db().from("speaker_map").select("el_session_id, speaker_label, display_name, person_id, merged_into_label, needs_confirm, named_by, split, suggested_name").eq("meeting_id", id)).data ??
      []) as (SpeakerRead & { suggested_name: string | null })[];

  it("candidates: this org's people and earlier confirmed names, never another org's", async () => {
    const earlier = await meeting();
    await db().from("speaker_map").insert({ meeting_id: earlier.id, el_session_id: earlier.sessionId, speaker_label: "speaker_0", display_name: "Lova Lind", named_by: "human" });
    await db().from("speaker_map").insert({ meeting_id: earlier.id, el_session_id: earlier.sessionId, speaker_label: "speaker_1", display_name: "Osäker Olle", needs_confirm: true, named_by: "round" });
    const other = await meeting(otherOrgId);
    await db().from("speaker_map").insert({ meeting_id: other.id, el_session_id: other.sessionId, speaker_label: "speaker_0", display_name: "Yngve Ylander", named_by: "human" });
    const now = await meeting();
    const names = (await loadCandidates({ id: now.id, org_id: orgId })).map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(["Magnus Ek", "Lova Lind"]));
    expect(names).not.toContain("Zelda Zorn");
    expect(names).not.toContain("Yngve Ylander");
    expect(names).not.toContain("Osäker Olle");
  });

  it("a late self-introduction names the label (after the round's minutes); a person's naming is never replaced", async () => {
    const m = await meeting();
    const late = 6 * 60_000;
    const segs = [
      seg({ el_session_id: m.sessionId, speaker: "speaker_0", text: "Hej.", start_ms: 0 }),
      seg({ el_session_id: m.sessionId, speaker: "speaker_1", text: "Hej, jag heter Miguel Ruiz.", start_ms: late }),
      seg({ el_session_id: m.sessionId, speaker: "speaker_2", text: "Det är Nora här.", start_ms: late + 5000 }),
    ];
    await db().from("speaker_map").insert({ meeting_id: m.id, el_session_id: m.sessionId, speaker_label: "speaker_2", display_name: "Karin", named_by: "human" });
    expect(await applySmartNames({ id: m.id, org_id: orgId }, segs, await rows(m.id))).toBe(true);
    const after = await rows(m.id);
    expect(after.find((r) => r.speaker_label === "speaker_1")).toMatchObject({ display_name: "Miguel Ruiz", named_by: "intro", needs_confirm: false });
    expect(after.find((r) => r.speaker_label === "speaker_2")).toMatchObject({ display_name: "Karin", named_by: "human" });
  });

  it("being addressed stores a suggestion only (display_name stays the label), from the candidates only", async () => {
    const m = await meeting();
    const segs = [
      seg({ el_session_id: m.sessionId, segment_index: 0, speaker: "speaker_0", text: "Magnus, du tar det?", start_ms: 0, end_ms: 2000 }),
      seg({ el_session_id: m.sessionId, segment_index: 1, speaker: "speaker_1", text: "Absolut.", start_ms: 3000, end_ms: 4000 }),
      seg({ el_session_id: m.sessionId, segment_index: 2, speaker: "speaker_0", text: "Zelda, du då?", start_ms: 10_000, end_ms: 12_000 }),
      seg({ el_session_id: m.sessionId, segment_index: 3, speaker: "speaker_2", text: "Ja.", start_ms: 13_000, end_ms: 14_000 }),
    ];
    await applySmartNames({ id: m.id, org_id: orgId }, segs, await rows(m.id));
    const after = await rows(m.id);
    expect(after.find((r) => r.speaker_label === "speaker_1")).toMatchObject({ display_name: "speaker_1", suggested_name: "Magnus Ek" });
    expect(after.find((r) => r.speaker_label === "speaker_2")).toBeUndefined();
    expect((await loadSuggestions(m.id)).get(`${m.sessionId}::speaker_1`)?.name).toBe("Magnus Ek");
  });

  it("the voice nudge counts only confirmed namings of this user's own person, in real meetings", async () => {
    const me = await createTestUser("nudged");
    const { data: person } = await db().from("people").insert({ org_id: orgId, name: "Nina Nord", member_user_id: me.id }).select("id").single();
    const name = async (confirmed: boolean) => {
      const m = await meeting();
      await db().from("speaker_map").insert({
        meeting_id: m.id,
        el_session_id: m.sessionId,
        speaker_label: "speaker_0",
        display_name: "Nina Nord",
        person_id: person!.id,
        needs_confirm: !confirmed,
        named_by: "human",
      });
    };
    await name(true);
    await name(true);
    await name(false); // a guess waiting for "Stämmer" does not count
    expect(await namedMeetingCount(me.id)).toBe(2);
    await name(true);
    expect(await namedMeetingCount(me.id)).toBe(NUDGE_MEETINGS);
    expect(await namedMeetingCount(owner.id)).toBe(0);
  });

  it("the name round reads an unclear later intro of a late joiner as a hint, in the same one call", async () => {
    const m = await meeting();
    await db().from("el_sessions").update({ name_round_at: null }).eq("id", m.sessionId);
    const r = await ingestSegments(m.id, [
      { elSessionId: m.sessionId, segmentIndex: 0, runIndex: 0, speaker: "speaker_0", text: "Välkomna allihop.", startMs: 0, endMs: 2000 },
      { elSessionId: m.sessionId, segmentIndex: 1, runIndex: 0, speaker: "speaker_3", text: "Det är Omar Said.", startMs: 7 * 60_000, endMs: 7 * 60_000 + 2000 },
    ]);
    expect(r.stored).toBe(2);
    const calls: { later?: unknown[] }[] = [];
    const out = await runNameRound({ id: m.id, org_id: orgId }, m.sessionId, {
      extract: async (_segs, _known, opts) => {
        calls.push({ later: opts?.later });
        return [{ elSessionId: m.sessionId, speakerLabel: "speaker_3", name: "Omar Said", needsConfirm: false }];
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].later).toEqual([expect.objectContaining({ speaker: "speaker_3", text: "Det är Omar Said." })]);
    expect(out).toMatchObject({ status: "ok", named: [expect.objectContaining({ speakerLabel: "speaker_3", name: "Omar Said" })] });
  });
});
