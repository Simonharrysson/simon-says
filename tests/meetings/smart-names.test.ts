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
const { applySmartNames, exactCandidate, loadCandidates, loadEnrolled, loadSuggestions, voiceAllows, withSuggestions } = await import("@/lib/names/smart");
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


describe("intro checks (pure)", () => {
  const cands = [
    { name: "Magnus Ek", personId: "p-magnus" },
    { name: "Karin Berg", personId: "p-karin-b" },
    { name: "Karin Ek", personId: "p-karin-e" },
  ];
  it("(a) only an exact candidate: the full name, or a first name only one candidate has", () => {
    expect(exactCandidate("magnus ek", cands)?.personId).toBe("p-magnus");
    expect(exactCandidate("Magnus", cands)?.name).toBe("Magnus Ek");
    expect(exactCandidate("Karin", cands)).toBeNull(); // two Karins
    expect(exactCandidate("Magnus Eck", cands)).toBeNull(); // near is not exact
    expect(exactCandidate("Zlatan", cands)).toBeNull();
  });
  it("(b) an enrolled person's name needs the voice read to have covered that line and matched them, at least 70", () => {
    const line = { el_session_id: "s", segment_index: 4, run_index: 0, speaker: "speaker_1", text: "", start_ms: 0 };
    const enrolled = { personIds: new Set(["p-magnus"]), names: new Set(["magnus ek"]) };
    const v = (personId: string, confidence: number) => ({ lines: new Map([["s:4:0", { personId, level: "match", confidence }]]) });
    const none = { lines: new Map() };
    expect(voiceAllows(cands[1], line, none, enrolled)).toBe(true); // no profile
    expect(voiceAllows(cands[0], line, none, enrolled)).toBe(false); // not covered yet (no turns, Röster off, lagging)
    expect(voiceAllows(cands[0], line, v("p-magnus", 69), enrolled)).toBe(false);
    expect(voiceAllows(cands[0], line, v("p-other", 95), enrolled)).toBe(false);
    expect(voiceAllows(cands[0], line, v("p-magnus", 70), enrolled)).toBe(true);
    // A candidate without a person id is still enrolled by name; an unreadable profile list closes everything.
    expect(voiceAllows({ name: "Magnus Ek", personId: null }, line, none, enrolled)).toBe(false);
    expect(voiceAllows(cands[1], line, none, { personIds: new Set(), names: new Set(), unknown: true })).toBe(false);
  });
  it("rollback-safe: an intro is stored as a round name; only the 0098 column makes it an intro", () => {
    const row = { el_session_id: "s", speaker_label: "speaker_1", display_name: "Magnus Ek", named_by: "round" as const };
    expect(withSuggestions([row], new Map())[0].named_by).toBe("round");
    expect(withSuggestions([row], new Map([["s::speaker_1", { intro: true }]]))[0].named_by).toBe("intro");
    expect(withSuggestions([{ ...row, named_by: "human" as const }], new Map([["s::speaker_1", { intro: true }]]))[0].named_by).toBe("human");
  });
});

describe.skipIf(!hasLocalSupabase)("applySmartNames (0098)", () => {
  let owner: TestUser;
  let orgId: string;
  let otherOrgId: string;
  const personIds: Record<string, string> = {};
  const db = () => adminClient();

  beforeAll(async () => {
    owner = await createTestUser("smart");
    const a = await createOrg(owner.db, "Roddklubben");
    const b = await createOrg(owner.db, "Schackklubben");
    if (!a.ok || !b.ok) throw new Error("org");
    orgId = a.id;
    otherOrgId = b.id;
    // Magnus has a voice profile (Röster) as a member; no meeting has any voice_turns.
    const magnus = await createTestUser("magnus");
    await db().from("org_members").insert({ org_id: orgId, user_id: magnus.id, role: "member" });
    await db().from("voice_profiles").insert({ user_id: magnus.id, voiceprint_enc: "fictional-voiceprint", model: "ecapa-voxceleb-1", consent_at: new Date().toISOString(), consent_version: "test" });
    const { data: ppl } = await db()
      .from("people")
      .insert([
        { org_id: orgId, name: "Magnus Ek", member_user_id: magnus.id },
        { org_id: orgId, name: "Miguel Ruiz" },
      ])
      .select("id, name");
    for (const p of ppl ?? []) personIds[p.name as string] = p.id as string;
    // Another förening's person: never a candidate here.
    await db().from("people").insert([{ org_id: otherOrgId, name: "Zelda Zorn" }]);
  });

  async function meeting(org = orgId, extra: Record<string, unknown> = {}) {
    const id = randomUUID();
    const { error } = await db().from("meetings").insert({
      ...extra,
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
    ((await db().from("speaker_map").select("el_session_id, speaker_label, display_name, person_id, merged_into_label, needs_confirm, named_by, split, suggested_name, name_source").eq("meeting_id", id)).data ??
      []) as (SpeakerRead & { suggested_name: string | null; name_source: string | null })[];

  it("candidates: people rows and names a PERSON gave in open meetings of this org; never round/intro names, private or group meetings, or another org", async () => {
    const earlier = await meeting();
    const name = (m: { id: string; sessionId: string }, label: string, display_name: string, more: Record<string, unknown> = {}) =>
      db().from("speaker_map").insert({ meeting_id: m.id, el_session_id: m.sessionId, speaker_label: label, display_name, named_by: "human", ...more });
    await name(earlier, "speaker_0", "Lova Lind");
    await name(earlier, "speaker_1", "Rune Rundh", { named_by: "round" }); // a round (or intro) name: someone's own claim
    await name(earlier, "speaker_2", "Osäker Olle", { needs_confirm: true });
    const priv = await meeting(orgId, { private: true });
    await name(priv, "speaker_0", "Pia Privat");
    const { data: group } = await db().from("groups").insert({ org_id: orgId, name: "Styrelsen" }).select("id").single();
    const grouped = await meeting(orgId, { group_id: group!.id });
    await name(grouped, "speaker_0", "Gun Grupp");
    const other = await meeting(otherOrgId);
    await name(other, "speaker_0", "Yngve Ylander");
    const now = await meeting();
    const names = (await loadCandidates({ id: now.id, org_id: orgId })).map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(["Magnus Ek", "Miguel Ruiz", "Lova Lind"]));
    for (const never of ["Zelda Zorn", "Yngve Ylander", "Osäker Olle", "Rune Rundh", "Pia Privat", "Gun Grupp"]) expect(names).not.toContain(never);
  });

  const late = 6 * 60_000;
  const people = async () => ((await db().from("people").select("name").eq("org_id", orgId)).data ?? []).map((p) => p.name as string).sort();

  it("a late clear intro of a known person names the label, stored as a round name + name_source 'intro'; a person's naming is never replaced", async () => {
    const m = await meeting();
    const segs = [
      seg({ el_session_id: m.sessionId, speaker: "speaker_0", text: "Hej.", start_ms: 0 }),
      seg({ el_session_id: m.sessionId, segment_index: 1, speaker: "speaker_1", text: "Hej, jag heter Miguel Ruiz.", start_ms: late }),
      seg({ el_session_id: m.sessionId, segment_index: 2, speaker: "speaker_2", text: "Hej, jag heter Magnus.", start_ms: late + 5000 }),
    ];
    await db().from("speaker_map").insert({ meeting_id: m.id, el_session_id: m.sessionId, speaker_label: "speaker_2", display_name: "Karin", named_by: "human" });
    expect(await applySmartNames({ id: m.id, org_id: orgId }, segs, await rows(m.id))).toBe(true);
    const after = await rows(m.id);
    expect(after.find((r) => r.speaker_label === "speaker_1")).toMatchObject({
      display_name: "Miguel Ruiz",
      person_id: personIds["Miguel Ruiz"],
      named_by: "round",
      name_source: "intro",
      needs_confirm: false,
    });
    expect(after.find((r) => r.speaker_label === "speaker_2")).toMatchObject({ display_name: "Karin", named_by: "human", suggested_name: null });
  });

  it("spoofing: an unknown name, or an enrolled person's name with no voice_turns yet (Röster off or lagging), is only a suggestion; never a new person", async () => {
    const m = await meeting();
    // Who HAS a profile, read without any voice_turns.
    expect((await loadEnrolled(m.id)).personIds.has(personIds["Magnus Ek"])).toBe(true);
    const before = await people();
    const segs = [
      seg({ el_session_id: m.sessionId, speaker: "speaker_0", text: "Välkomna.", start_ms: 0 }),
      seg({ el_session_id: m.sessionId, segment_index: 1, speaker: "speaker_1", text: "Hej, jag heter Nils Nyman.", start_ms: late }),
      seg({ el_session_id: m.sessionId, segment_index: 2, speaker: "speaker_2", text: "Hej, jag heter Magnus Ek.", start_ms: late + 5000 }),
    ];
    // No voices at all (what the tick passes with no voice_turns): the real enrolled set is read.
    await applySmartNames({ id: m.id, org_id: orgId }, segs, await rows(m.id), { voices: { lines: new Map() } });
    const after = await rows(m.id);
    expect(after.find((r) => r.speaker_label === "speaker_1")).toMatchObject({ display_name: "speaker_1", suggested_name: "Nils Nyman", name_source: null });
    expect(after.find((r) => r.speaker_label === "speaker_2")).toMatchObject({ display_name: "speaker_2", suggested_name: "Magnus Ek", name_source: null });
    expect(await people()).toEqual(before);
  });

  it("the voice job lags: a suggestion until Magnus's own voice covers the line, then certain; demoted again if the voice says otherwise", async () => {
    const m = await meeting();
    const segs = [
      seg({ el_session_id: m.sessionId, speaker: "speaker_0", text: "Välkomna.", start_ms: 0 }),
      seg({ el_session_id: m.sessionId, segment_index: 2, speaker: "speaker_2", text: "Hej, jag heter Magnus Ek.", start_ms: late }),
    ];
    const current = async () => withSuggestions(await rows(m.id), await loadSuggestions(m.id));
    const lineKey = `${m.sessionId}:2:0`;
    await applySmartNames({ id: m.id, org_id: orgId }, segs, await current(), { voices: { lines: new Map() } });
    expect((await rows(m.id)).find((r) => r.speaker_label === "speaker_2")).toMatchObject({ display_name: "speaker_2", suggested_name: "Magnus Ek" });

    const his = { lines: new Map([[lineKey, { personId: personIds["Magnus Ek"], level: "match", confidence: 82 }]]) };
    await applySmartNames({ id: m.id, org_id: orgId }, segs, await current(), { voices: his });
    expect((await rows(m.id)).find((r) => r.speaker_label === "speaker_2")).toMatchObject({ display_name: "Magnus Ek", name_source: "intro", suggested_name: null });

    const someoneElse = { lines: new Map([[lineKey, { personId: "p-not-magnus", level: "match", confidence: 90 }]]) };
    await applySmartNames({ id: m.id, org_id: orgId }, segs, await current(), { voices: someoneElse });
    expect((await rows(m.id)).find((r) => r.speaker_label === "speaker_2")).toMatchObject({
      display_name: "speaker_2",
      named_by: null,
      name_source: null,
      suggested_name: "Magnus Ek",
    });
  });

  it("a label with a different confident name gets the intro as a suggestion, never an overwrite", async () => {
    const m = await meeting();
    await db().from("speaker_map").insert({ meeting_id: m.id, el_session_id: m.sessionId, speaker_label: "speaker_1", display_name: "Magnus Ek", named_by: "round", needs_confirm: false });
    const segs = [
      seg({ el_session_id: m.sessionId, speaker: "speaker_0", text: "Välkomna.", start_ms: 0 }),
      seg({ el_session_id: m.sessionId, segment_index: 1, speaker: "speaker_1", text: "Hej, jag heter Miguel Ruiz.", start_ms: late }),
    ];
    await applySmartNames({ id: m.id, org_id: orgId }, segs, await rows(m.id));
    expect((await rows(m.id)).find((r) => r.speaker_label === "speaker_1")).toMatchObject({ display_name: "Magnus Ek", named_by: "round", suggested_name: "Miguel Ruiz", name_source: null });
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
    expect((await loadSuggestions(m.id)).get(`${m.sessionId}::speaker_1`)?.suggestion?.name).toBe("Magnus Ek");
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
