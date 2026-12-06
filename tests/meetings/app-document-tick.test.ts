import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import type { MeetingRow, NoteItemRow } from "@/lib/db/types";
import type { UpdateNotesInput, UpdateNotesResult } from "@/lib/notes/engine";
import type { NotesItem } from "@/lib/notes/schema";
import type { Topic } from "@/lib/notes/topics";

// PR D (spec 2026-12-02 "The protocol lives in Simon Says"): a meeting started after the switch has
// no Google Doc. runTick end to end against the local stack with a fake Claude: the engine's input
// comes from the stored rows (a person's app edit reaches it as a locked line, never rewritten), the
// output is stored as the in-app document (topics for Standard, the template's items for a format),
// and nothing ever reads or writes a Doc (those deps throw). Fictional people only.

type EnvOverride = { KILL_SWITCH?: boolean; GLOBAL_DAILY_HOURS?: number; GLOBAL_DAILY_USD?: number };
const envOverride = vi.hoisted(() => ({}) as EnvOverride);
vi.mock("@/lib/env", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/env")>();
  const { testEnv } = await import("@/test/env");
  const base = mod.parseEnv({
    ...testEnv,
    SUPABASE_URL: process.env.LOCAL_SUPABASE_API_URL ?? "http://127.0.0.1:54321",
    SUPABASE_ANON_KEY: process.env.LOCAL_SUPABASE_ANON_KEY ?? "anon",
    SUPABASE_SERVICE_ROLE_KEY: process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY ?? "service",
  });
  return { ...mod, getEnv: () => ({ ...base, ...envOverride }) };
});

const tick = await import("@/lib/meetings/tick");
const { createOrg } = await import("@/lib/db/orgs");
const { ingestSegments } = await import("@/lib/segments/ingest");
const { SYSTEM_PROMPT, TOPICS_SYSTEM_PROMPT } = await import("@/lib/notes/prompt");
const { ensurePrivatSpace } = await import("@/lib/privat/space");
const { AGENDA_SYSTEM_PROMPT } = await import("@/lib/notes/agenda-prompt");
const { buildRequest } = await import("@/lib/notes/engine");

const STARTED = new Date("2026-12-03T17:05:00Z");

describe.skipIf(!hasLocalSupabase)("ticks without a Google Doc (PR D)", () => {
  let starter: TestUser;
  let orgId: string;

  beforeAll(async () => {
    starter = await createTestUser("appdocticker");
    const r = await createOrg(starter.db, "Kafé Lärkan");
    if (!r.ok) throw new Error("org");
    orgId = r.id;
    await adminClient().from("orgs").update({ require_task_fields: false }).eq("id", orgId);
  });

  beforeEach(() => {
    for (const k of Object.keys(envOverride)) delete envOverride[k as keyof EnvOverride];
    envOverride.GLOBAL_DAILY_HOURS = 1_000_000;
    envOverride.GLOBAL_DAILY_USD = 1_000_000;
  });

  /** A meeting as startMeeting leaves it since PR D: no Doc fields at all. */
  async function appMeeting(extra: Record<string, unknown>) {
    const id = randomUUID();
    // extra may name another org (a Privat space) and its starter.
    const { error } = await adminClient()
      .from("meetings")
      .insert({
        id,
        org_id: orgId,
        started_by: starter.id,
        doc_id: null,
        notes_tab_id: null,
        transcript_tab_id: null,
        header_range: null,
        header_rendered: null,
        status: "live",
        consent_confirmed_at: STARTED.toISOString(),
        started_at: STARTED.toISOString(),
        last_heartbeat_at: new Date().toISOString(),
        ...extra,
      });
    if (error) throw new Error(error.message);
    const sessionId = `el-${randomUUID()}`;
    const { error: se } = await adminClient()
      .from("el_sessions")
      .insert({ id: sessionId, meeting_id: id, max_seconds: 3600, started_at: STARTED.toISOString(), name_round_at: new Date().toISOString() });
    if (se) throw new Error(se.message);
    return { id, sessionId };
  }

  let segCounter = 0;
  const say = (meetingId: string, sessionId: string, text: string, startMs: number) =>
    ingestSegments(meetingId, [{ elSessionId: sessionId, segmentIndex: segCounter++, runIndex: 0, speaker: "speaker_0", text, startMs, endMs: startMs + 500 }]);

  const noGoogle = () => {
    throw new Error("PR D: a meeting without a Doc never talks to Google");
  };

  function fakes(answer: (input: UpdateNotesInput) => { items: NotesItem[]; topics?: Topic[] }) {
    const calls: UpdateNotesInput[] = [];
    const deps: Partial<import("@/lib/meetings/tick").TickDeps> = {
      summarizeMeeting: async () => ({ ok: false, reason: "request", detail: "fake", usage: null }),
      getAuth: noGoogle,
      getOrgAuth: noGoogle,
      readNotes: noGoogle,
      render: noGoogle,
      appendTranscript: noGoogle,
      extractNames: async () => [],
      updateNotes: async (input): Promise<UpdateNotesResult> => {
        calls.push(input);
        const out = answer(input);
        return {
          ops: [],
          items: out.items,
          ...(out.topics ? { topics: out.topics } : {}),
          usage: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, usd: 0.0001 },
          stopReason: "end_turn",
          dropped: 0,
          nextId: "n9",
          failure: null,
        };
      },
      mailer: { send: async () => false },
      sleep: async () => undefined,
      now: () => new Date("2026-12-03T17:31:00Z"),
    };
    return { deps, calls };
  }

  const read = async (id: string) => (await adminClient().from("meetings").select("*").eq("id", id).single()).data as MeetingRow;
  const noteRows = async (id: string) => ((await adminClient().from("note_items").select("*").eq("meeting_id", id)).data ?? []) as NoteItemRow[];
  const backdate = (id: string) => adminClient().from("meetings").update({ last_tick_at: new Date(Date.now() - 46_000).toISOString() }).eq("id", id);

  it("Standard: topic-led from the stored topics; lines under their topic, tasks copied to Att göra, the outline for the page", async () => {
    const { id, sessionId } = await appMeeting({ layout: "v1", section_ranges: { app_topics: true } });
    await say(id, sessionId, "Hyran för lokalen är fyratusen i månaden", 1000);
    const lokalen: Topic = { key: "ag-1", label: "Lokalen" };
    const fest: Topic = { key: "ag-2", label: "Sommarfesten" };
    const f = fakes((input) =>
      input.items.length === 0
        ? {
            items: [
              { id: "n3", section: "note", text: "Hyran 4 000 kr i månaden", anchor: "ag-1" },
              { id: "n4", section: "decision", text: "Vi hyr lokalen från mars", anchor: "ag-1" },
            ],
            topics: [lokalen],
          }
        : {
            items: [...input.items, { id: "n5", section: "action", text: "Boka parken", owner: "Samir Haddad", anchor: "ag-2" }],
            topics: [...(input.topics ?? []), fest],
          },
    );
    expect(await tick.runTick(id, { final: false }, f.deps)).toBe("ok");
    expect(f.calls[0].topics).toEqual([]);
    expect(f.calls[0].notesTabText).toBe("");
    expect(buildRequest(f.calls[0]).system).toBe(TOPICS_SYSTEM_PROMPT);
    let m = await read(id);
    expect(m.doc_id).toBeNull();
    expect(m.section_ranges).toMatchObject({ app_topics: true, topic_labels: { "ag-1": "Lokalen" } });
    expect(m.agenda_outline).toEqual([{ key: "ag-1", label: "Lokalen", role: "topic" }]);
    let rows = await noteRows(id);
    expect(rows.find((r) => r.id === "n3")).toMatchObject({ anchor: "ag-1", kind: "note", locked: false });
    expect(rows.find((r) => r.id === "n4")).toMatchObject({ anchor: "ag-1", kind: "decision" });

    await say(id, sessionId, "Samir bokar parken till sommarfesten", 2000);
    await backdate(id);
    expect(await tick.runTick(id, { final: false }, f.deps)).toBe("ok");
    // The topics come back from storage (no headings to read).
    expect(f.calls[1].topics).toEqual([lokalen]);
    rows = await noteRows(id);
    expect(rows.find((r) => r.id === "n5")).toMatchObject({ anchor: "ag-2", kind: "task" });
    expect(rows.find((r) => r.id === "n5-t")).toMatchObject({ anchor: "tasks", copy_of: "n5" });
    m = await read(id);
    expect(m.section_ranges).toMatchObject({ topic_labels: { "ag-1": "Lokalen", "ag-2": "Sommarfesten" } });
  });

  describe("a Privat recording (fictional study group)", () => {
    let recorder: TestUser;
    let space: string;
    let contextId: string;
    beforeAll(async () => {
      recorder = await createTestUser("privtopics");
      space = await ensurePrivatSpace(recorder.db);
      const { data, error } = await recorder.db.from("contexts").insert({ org_id: space, name: "Studiecirkel" }).select("id").single();
      if (error) throw new Error(error.message);
      contextId = data.id;
    });
    const privatMeeting = (sectionRanges: Record<string, unknown>) =>
      appMeeting({ org_id: space, started_by: recorder.id, context_id: contextId, layout: "v1", section_ranges: sectionRanges });

    it("a new one (the flag) is topic-led like Standard: lines under their topic, tasks copied to Att göra", async () => {
      const { id, sessionId } = await privatMeeting({ app_topics: true });
      await say(id, sessionId, "Kapitel fyra handlar om grafer och jag läser kapitel fem till fredag", 1000);
      const grafer: Topic = { key: "ag-1", label: "Grafer" };
      const f = fakes(() => ({
        items: [
          { id: "n3", section: "note", text: "Kapitel 4 handlar om grafer", anchor: "ag-1" },
          { id: "n4", section: "action", text: "Läsa kapitel 5", owner: "Alva Lind", due: "fredag", anchor: "ag-1" },
        ],
        topics: [grafer],
      }));
      expect(await tick.runTick(id, { final: false }, f.deps)).toBe("ok");
      expect(f.calls[0].topics).toEqual([]);
      expect(buildRequest(f.calls[0]).system).toBe(TOPICS_SYSTEM_PROMPT);
      const m = await read(id);
      expect(m.section_ranges).toMatchObject({ app_topics: true, topic_labels: { "ag-1": "Grafer" } });
      expect(m.agenda_outline).toEqual([{ key: "ag-1", label: "Grafer", role: "topic" }]);
      const rows = await noteRows(id);
      expect(rows.find((r) => r.id === "n3")).toMatchObject({ anchor: "ag-1", kind: "note" });
      expect(rows.find((r) => r.id === "n4")).toMatchObject({ anchor: "ag-1", kind: "task" });
      expect(rows.find((r) => r.id === "n4-t")).toMatchObject({ anchor: "tasks", copy_of: "n4" });
    });

    it("2026-12-06: cited lines resolved for the owner check only; the recorder's own certain promise makes her the owner; nothing shown or shared changes", async () => {
      const { applyOps } = await import("@/lib/notes/engine");
      const { readMoments } = await import("@/lib/meetings/moments");
      const admin = adminClient();
      const { id, sessionId } = await privatMeeting({ app_topics: true });
      // Invented: the recorder names her own label (a person's naming: certain); an unnamed voice promises too.
      const base = segCounter;
      await ingestSegments(id, [
        { elSessionId: sessionId, segmentIndex: segCounter++, runIndex: 0, speaker: "speaker_0", text: "Okej, jag bokar grupprummet till fredag.", startMs: 1000, endMs: 1500 },
        { elSessionId: sessionId, segmentIndex: segCounter++, runIndex: 0, speaker: "speaker_1", text: "Jag fixar sammanfattningen.", startMs: 2000, endMs: 2500 },
      ]);
      expect((await admin.from("speaker_map").insert({ meeting_id: id, el_session_id: sessionId, speaker_label: "speaker_0", display_name: "Vera Nord", named_by: "human" })).error).toBeNull();
      let cite = true;
      const f = fakes((input) => {
        // The tasks come on an early tick; the final pass adds nothing (its owner check reads the stored keys).
        const ops = cite
          ? [
              { op: "add" as const, item: { id: "a", section: "action" as const, text: "Boka grupprummet" }, src: ["00:00:01"], topic: "Grafer" },
              { op: "add" as const, item: { id: "b", section: "action" as const, text: "Fixa sammanfattningen" }, src: ["00:00:02"], topic: "Grafer" },
            ]
          : [];
        const r = applyOps(input.items, ops, { nextId: input.nextId, sources: input.sources, topics: input.topics });
        return { items: r.items, ...(r.topics ? { topics: r.topics } : {}) };
      });
      expect(await tick.runTick(id, { final: false }, f.deps)).toBe("ok");
      // Resolved on the server from the lines it sent: the prompt is the same as before.
      expect(f.calls[0].sources?.get("00:00:01")?.length).toBe(1);
      const tasks = async () =>
        (await noteRows(id)).filter((r) => r.section === "action" && !r.copy_of).sort((x, y) => x.id.localeCompare(y.id));
      const first = await tasks();
      // Kept as the owner check's input only: the segment keys, never a time.
      expect(first.map((r) => [r.text, r.source_segment_ids, r.said_at_ms ?? null, r.owner])).toEqual([
        ["Boka grupprummet", [`${sessionId}:${base}:0`], null, null],
        ["Fixa sammanfattningen", [`${sessionId}:${base + 1}:0`], null, null],
      ]);

      cite = false;
      await backdate(id);
      expect(await tick.runTick(id, { final: true }, f.deps)).toBe("ok");
      const again = f.calls[1].items.find((i) => i.text === "Boka grupprummet");
      expect(again?.sources).toEqual([`${sessionId}:${base}:0`]);
      expect(again?.saidAtMs).toBeUndefined();
      const last = await tasks();
      // Her own certain promise: hers. The unnamed voice's: nobody's (identity rules unchanged).
      expect(last.map((r) => [r.text, r.owner, (r as { owner_inferred?: string | null }).owner_inferred ?? null, r.said_at_ms ?? null])).toEqual([
        ["Boka grupprummet", "Vera Nord", "Vera Nord", null],
        ["Fixa sammanfattningen", null, null, null],
      ]);
      // Who may read the transcript is unchanged: never a Privat space, not even its owner (0069).
      expect((await readMoments(admin, recorder.id, id, last.map((r) => r.id), 3)).size).toBe(0);
      expect((await admin.rpc("transcript_visible", { p_user: recorder.id, p_meeting_id: id })).data).toBe(false);
    });

    it("one started before (no flag) keeps its flat layout: the v1 prompt, no topics, no outline", async () => {
      const { id, sessionId } = await privatMeeting({});
      await say(id, sessionId, "Kapitel fyra handlar om grafer", 1000);
      const f = fakes(() => ({ items: [{ id: "n3", section: "note", text: "Kapitel 4 handlar om grafer" }] }));
      expect(await tick.runTick(id, { final: false }, f.deps)).toBe("ok");
      expect(f.calls[0].topics).toBeUndefined();
      expect(buildRequest(f.calls[0]).system).toBe(SYSTEM_PROMPT);
      const m = await read(id);
      expect(m.agenda_outline ?? null).toBeNull();
      expect((await noteRows(id)).find((r) => r.id === "n3")).toMatchObject({ section: "note" });
      expect((await noteRows(id)).some((r) => r.id.endsWith("-t"))).toBe(false);
    });
  });

  it("a person's app edit reaches the engine as a locked line and is never rewritten or removed", async () => {
    const { id, sessionId } = await appMeeting({ layout: "v1", section_ranges: { app_topics: true } });
    await say(id, sessionId, "Hyran är fyratusen", 1000);
    const lokalen: Topic = { key: "ag-1", label: "Lokalen" };
    let second = false;
    const f = fakes((input) =>
      !second
        ? { items: [{ id: "n3", section: "note", text: "Hyran 4 000 kr", anchor: "ag-1" }], topics: [lokalen] }
        : // Claude tries to reword the line and to drop it: neither may land.
          { items: [{ id: "n3", section: "note", text: "Hyran är 5 000 kr", anchor: "ag-1" }], topics: input.topics },
    );
    expect(await tick.runTick(id, { final: false }, f.deps)).toBe("ok");
    // The app edit (lib/document/apply.ts): locked, edited_at, edited_by.
    const editedAt = new Date().toISOString();
    const { error } = await adminClient()
      .from("note_items")
      .update({ text: "Hyran 4 200 kr i månaden", locked: true, edited_at: editedAt, edited_by: starter.id })
      .eq("meeting_id", id)
      .eq("id", "n3");
    if (error) throw new Error(error.message);
    second = true;
    await say(id, sessionId, "Och el ingår", 2000);
    await backdate(id);
    expect(await tick.runTick(id, { final: false }, f.deps)).toBe("ok");
    const input = f.calls[1];
    expect(input.locked.map((i) => [i.id, i.text])).toEqual([["n3", "Hyran 4 200 kr i månaden"]]);
    expect(input.items.map((i) => i.id)).not.toContain("n3");
    const n3 = (await noteRows(id)).find((r) => r.id === "n3")!;
    expect(n3).toMatchObject({ text: "Hyran 4 200 kr i månaden", locked: true, deleted_by_human: false });
    expect(Date.parse(n3.edited_at!)).toBe(Date.parse(editedAt));
  });

  it("a template's format: the agenda is the outline set at the start, lines land under its items, tasks are copied", async () => {
    const outline = [
      { key: "ag-1", label: "Godkänn dagordning", role: "procedural" },
      { key: "ag-2", label: "Övriga punkter", role: "topic" },
      { key: "ag-3", label: "Övrigt", role: "other" },
    ];
    const { id, sessionId } = await appMeeting({
      layout: "format",
      section_ranges: {},
      agenda_outline: outline,
      agenda_roles: Object.fromEntries(outline.map((o) => [o.key, o.role])),
    });
    await say(id, sessionId, "Karin bokar lokalen till fredag", 1000);
    const f = fakes(() => ({
      items: [
        { id: "n1", section: "decision", text: "Dagordningen godkänns", anchor: "ag-1" },
        { id: "n2", section: "action", text: "Boka lokalen", owner: "Karin Ek", due: "fredag", anchor: "ag-2" },
      ],
    }));
    expect(await tick.runTick(id, { final: false }, f.deps)).toBe("ok");
    const input = f.calls[0];
    expect(buildRequest(input).system).toBe(AGENDA_SYSTEM_PROMPT);
    expect(input.agenda?.anchors).toEqual(outline.map((o) => ({ ...o, humanText: "" })));
    expect(input.notesTabText).toBe("");
    const rows = await noteRows(id);
    expect(rows.find((r) => r.id === "n1")).toMatchObject({ anchor: "ag-1", kind: "decision" });
    expect(rows.find((r) => r.id === "n2")).toMatchObject({ anchor: "ag-2", kind: "task", owner: "Karin Ek", due: "fredag" });
    expect(rows.find((r) => r.id === "n2-t")).toMatchObject({ anchor: "tasks", copy_of: "n2" });
    // The outline stays what the start set (no Doc to scan).
    expect((await read(id)).agenda_outline).toEqual(outline);
  });

  it("a prepared agenda (Förbered möte, 0096) on Standard: its items are the outline, a point's note reaches the engine as the human text under it", async () => {
    const { prepOutline } = await import("@/lib/prep/model");
    // Standard (no format row: Enkel), started from a prepared agenda: layout "format", its points.
    const outline = prepOutline([
      { id: "followup", label: "Från förra veckan", role: "followup" },
      { id: "a:1", label: "Budget för våren", role: "topic", note: "Anna visar siffrorna" },
      { id: "f:1", label: "Övriga punkter", role: "topic" },
    ]);
    const { id, sessionId } = await appMeeting({
      layout: "format",
      format_profile_id: null,
      section_ranges: {},
      agenda_outline: outline,
      agenda_roles: Object.fromEntries(outline.map((o) => [o.key, o.role])),
    });
    await say(id, sessionId, "Budgeten för våren är fyrtiotusen", 1000);
    const f = fakes(() => ({ items: [{ id: "n1", section: "note", text: "Budgeten är 40 000 kr", anchor: "ag-2" }] }));
    expect(await tick.runTick(id, { final: false }, f.deps)).toBe("ok");
    const input = f.calls[0];
    expect(buildRequest(input).system).toBe(AGENDA_SYSTEM_PROMPT);
    expect(input.agenda?.anchors).toEqual([
      { key: "ag-1", label: "Från förra veckan", role: "followup", humanText: "" },
      { key: "ag-2", label: "Budget för våren", role: "topic", humanText: "Anna visar siffrorna" },
      { key: "ag-3", label: "Övriga punkter", role: "topic", humanText: "" },
    ]);
    expect((await noteRows(id)).find((r) => r.id === "n1")).toMatchObject({ anchor: "ag-2" });
    // The outline (and its note) stays what the start set.
    expect((await read(id)).agenda_outline).toEqual(outline);
    await adminClient().from("meetings").update({ status: "done", ended_at: new Date().toISOString() }).eq("id", id);
  });

  it("the fictional club's Testmöte (test_fixture): Claude gets the fixture's people, never the org's; no real owner_person_id is stored", async () => {
    const { AGENDA_TEST_PEOPLE } = await import("@/lib/testmeeting/fixture");
    const { data: real, error: pe } = await adminClient().from("people").insert({ org_id: orgId, name: "Karin Ek", role: "Ordförande" }).select("id").single();
    if (pe) throw new Error(pe.message);
    const outline = [{ key: "ag-1", label: "Övriga punkter", role: "topic" }];
    const { id, sessionId } = await appMeeting({
      is_test: true,
      test_fixture: true,
      layout: "format",
      section_ranges: {},
      agenda_outline: outline,
      agenda_roles: { "ag-1": "topic" },
    });
    await say(id, sessionId, "Karin bokar lokalen", 1000);
    const f = fakes(() => ({ items: [{ id: "n1", section: "action", text: "Boka lokalen", owner: "Karin Ek", anchor: "ag-1" }] }));
    expect(await tick.runTick(id, { final: false }, f.deps)).toBe("ok");
    const names = (f.calls[0].agenda?.people ?? []).map((p) => p.name);
    expect(names).toEqual(AGENDA_TEST_PEOPLE.map((p) => p.name));
    expect(names).not.toContain("Karin Ek");
    for (const r of await noteRows(id)) expect(r.owner_person_id ?? null).toBeNull();
    // The same meeting without the flag (a plain Testmöte) does use the org's people: the flag decides.
    const plain = await appMeeting({ is_test: true, layout: "format", section_ranges: {}, agenda_outline: outline, agenda_roles: { "ag-1": "topic" } });
    await say(plain.id, plain.sessionId, "Karin bokar lokalen", 1000);
    const g = fakes(() => ({ items: [{ id: "n1", section: "action", text: "Boka lokalen", owner: "Karin Ek", anchor: "ag-1" }] }));
    // A förening runs one meeting at a time: end the first.
    await adminClient().from("meetings").update({ status: "done", ended_at: new Date().toISOString() }).eq("id", id);
    expect(await tick.runTick(plain.id, { final: false }, g.deps)).toBe("ok");
    expect((await noteRows(plain.id)).find((r) => r.id === "n1")?.owner_person_id).toBe(real!.id);
    await adminClient().from("meetings").update({ status: "done", ended_at: new Date().toISOString() }).eq("id", plain.id);
  });

  it("a meeting started before PR D (a Doc) still goes through the Doc path: the deps that read it are called", async () => {
    const { id, sessionId } = await appMeeting({ layout: "v1", doc_id: `doc-${randomUUID()}`, notes_tab_id: "t.0", header_range: "h", header_rendered: "LIVE", section_ranges: {} });
    await say(id, sessionId, "Hej", 1000);
    const f = fakes(() => ({ items: [] }));
    const getAuth = vi.fn(noGoogle);
    // The Doc's grant is asked for (and refused here): it is never treated as docless.
    await tick.runTick(id, { final: false }, { ...f.deps, getAuth }).catch(() => "threw");
    expect(getAuth).toHaveBeenCalledWith(starter.id);
    expect(f.calls).toHaveLength(0);
  });
});
