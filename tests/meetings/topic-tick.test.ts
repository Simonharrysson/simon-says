import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OAuth2Client } from "google-auth-library";
import type { docs_v1 } from "@googleapis/docs";
import { adminClient, createTestUser, hasLocalSupabase, type TestUser } from "@/test/local-supabase";
import type { MeetingRow, NoteItemRow } from "@/lib/db/types";
import type { RenderResult } from "@/lib/docs/notes";
import type { UpdateNotesInput, UpdateNotesResult } from "@/lib/notes/engine";
import type { NotesItem } from "@/lib/notes/schema";
import type { Topic } from "@/lib/notes/topics";
import { TAB, docOf, paraEl } from "@/test/docsim";
import { applyDoc, linesOf } from "@/test/formatdoc";

// Standard, topic-led (lib/notes/topics.ts): runTick on a topic Doc, end to end against the local
// stack, with the Doc simulator and a fake Claude. Old v1 Docs keep tests/meetings/tick.test.ts.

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
const { renderedRows } = await import("@/lib/docs/notes");
const { parseNotesTab } = await import("@/lib/docs/tab");
const { TOPICS_SYSTEM_PROMPT } = await import("@/lib/notes/prompt");
const { buildRequest } = await import("@/lib/notes/engine");

type Doc = docs_v1.Schema$Document;
const STARTED = new Date("2026-12-03T17:05:00Z"); // 18:05 in Stockholm

describe.skipIf(!hasLocalSupabase)("ticks in a topic Doc (Standard)", () => {
  let starter: TestUser;
  let orgId: string;

  beforeAll(async () => {
    starter = await createTestUser("topicticker");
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

  /** A Standard meeting as startMeeting leaves it: the header line and "Att göra" (createMeetingDoc with topics). */
  async function topicMeeting() {
    const id = randomUUID();
    const header = `ss-${id}-header`;
    const tasks = `ss-${id}-sec-tasks`;
    const doc = docOf([paraEl("LIVE · uppdaterad –"), paraEl("Att göra", { style: "HEADING_3" })]);
    applyDoc(doc, [
      { createNamedRange: { name: header, range: { tabId: TAB, startIndex: 1, endIndex: 20 } } },
      { createNamedRange: { name: tasks, range: { tabId: TAB, startIndex: 21, endIndex: 29 } } },
    ]);
    const { error } = await adminClient()
      .from("meetings")
      .insert({
        id,
        org_id: orgId,
        started_by: starter.id,
        doc_id: `doc-${id}`,
        notes_tab_id: TAB,
        transcript_tab_id: null,
        header_range: header,
        header_rendered: "LIVE · uppdaterad –",
        section_ranges: { tasks },
        status: "live",
        consent_confirmed_at: STARTED.toISOString(),
        started_at: STARTED.toISOString(),
        last_heartbeat_at: new Date().toISOString(),
        layout: "v1",
      });
    if (error) throw new Error(error.message);
    const sessionId = `el-${randomUUID()}`;
    const { error: se } = await adminClient()
      .from("el_sessions")
      .insert({ id: sessionId, meeting_id: id, max_seconds: 3600, started_at: STARTED.toISOString(), name_round_at: new Date().toISOString() });
    if (se) throw new Error(se.message);
    return { id, sessionId, doc };
  }

  let segCounter = 0;
  const say = (meetingId: string, sessionId: string, text: string, startMs: number) =>
    ingestSegments(meetingId, [{ elSessionId: sessionId, segmentIndex: segCounter++, runIndex: 0, speaker: "speaker_0", text, startMs, endMs: startMs + 500 }]);

  function fakes(doc: Doc, answer: (input: UpdateNotesInput) => { items: NotesItem[]; topics: Topic[] }) {
    const calls: UpdateNotesInput[] = [];
    const deps: Partial<import("@/lib/meetings/tick").TickDeps> = {
      summarizeMeeting: async () => ({ ok: false, reason: "request", detail: "fake", usage: null }),
      getAuth: async () => ({}) as OAuth2Client,
      readNotes: async () => parseNotesTab(doc, TAB),
      render: async (_auth, m, rows, desired, rev, header, format): Promise<RenderResult> => {
        if (!format) throw new Error("topic Doc rendered without its planner");
        const tab = parseNotesTab(doc, TAB);
        if (tab.revisionId !== rev) return { status: "conflict" };
        const plan = format.plan(m, tab, rows, desired, { profile: format.profile, ownerLabel: format.ownerLabel, headerText: header });
        applyDoc(doc, plan.requests);
        return { status: "ok", rows: renderedRows(m.id, rows, desired, plan), headerRendered: plan.header };
      },
      appendTranscript: async () => undefined,
      extractNames: async () => [],
      updateNotes: async (input): Promise<UpdateNotesResult> => {
        calls.push(input);
        const out = answer(input);
        return {
          ops: [],
          items: out.items,
          topics: out.topics,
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

  it("topics as the meeting goes: headings with their lines, tasks collected in Att göra; now and attendees stay off the Doc", async () => {
    const { id, sessionId, doc } = await topicMeeting();
    await say(id, sessionId, "Hyran för lokalen är fyratusen i månaden", 1000);
    const lokalen: Topic = { key: "ag-1", label: "Lokalen" };
    const fest: Topic = { key: "ag-2", label: "Sommarfesten" };
    const first: NotesItem[] = [
      { id: "n1", section: "attendees", text: "Karin Ek" },
      { id: "n2", section: "now", text: "Lokalen och hyran" },
      { id: "n3", section: "note", text: "Hyran 4 000 kr i månaden", anchor: "ag-1" },
      { id: "n4", section: "decision", text: "Vi hyr lokalen från mars", anchor: "ag-1" },
    ];
    const f = fakes(doc, (input) =>
      input.items.length === 0
        ? { items: first, topics: [lokalen] }
        : {
            items: [...input.items, { id: "n5", section: "action", text: "Boka parken", owner: "Samir Haddad", anchor: "ag-2" }],
            topics: [...(input.topics ?? []), fest],
          },
    );
    expect(await tick.runTick(id, { final: false }, f.deps)).toBe("ok");
    // The topics prompt's input: topics (none yet) and our own lines kept apart.
    expect(f.calls[0].topics).toEqual([]);
    expect(buildRequest(f.calls[0]).system).toBe(TOPICS_SYSTEM_PROMPT);
    expect(linesOf(doc)).toEqual([
      "2026-12-03 · LIVE · uppdaterad 18:31",
      "Närvarande: Karin Ek",
      "Lokalen",
      "– Hyran 4 000 kr i månaden.",
      "✓ Vi hyr lokalen från mars.",
      "Att göra",
    ]);
    expect((await read(id)).section_ranges).toMatchObject({ "ag-1": `ss-${id}-ag-1` });
    let rows = await noteRows(id);
    expect(rows.find((r) => r.id === "n2")).toMatchObject({ section: "now", range_name: null, last_rendered_text: null });
    expect(rows.find((r) => r.id === "n3")).toMatchObject({ anchor: "ag-1" });

    await say(id, sessionId, "Samir bokar parken till sommarfesten", 2000);
    await backdate(id);
    expect(await tick.runTick(id, { final: false }, f.deps)).toBe("ok");
    // Claude sees its items (no server row, no copy), the topic read back from the Doc, and its lines as its own.
    expect(f.calls[1].topics).toEqual([lokalen]);
    expect(f.calls[1].items.map((i) => i.id).sort()).toEqual(["n1", "n2", "n3", "n4"]);
    expect(f.calls[1].ownLines).toEqual(expect.arrayContaining(["– Hyran 4 000 kr i månaden.", "Lokalen"]));
    expect(linesOf(doc)).toEqual([
      "2026-12-03 · LIVE · uppdaterad 18:31",
      "Närvarande: Karin Ek",
      "Lokalen",
      "– Hyran 4 000 kr i månaden.",
      "✓ Vi hyr lokalen från mars.",
      "Sommarfesten",
      "☐ Samir Haddad: Boka parken.",
      "Att göra",
      "☐ Samir Haddad: Boka parken.",
    ]);
    rows = await noteRows(id);
    expect(rows.find((r) => r.id === "n5-t")).toMatchObject({ anchor: "tasks", copy_of: "n5" });
    expect((await read(id)).section_ranges).toMatchObject({ "ag-2": `ss-${id}-ag-2`, tasks: `ss-${id}-sec-tasks` });
  });

  it("an old v1 Doc (five sections) never takes topics", async () => {
    const { id, sessionId, doc } = await topicMeeting();
    await adminClient()
      .from("meetings")
      .update({ section_ranges: { attendees: "a", decision: "b", action: "c", note: "d", now: "e" } })
      .eq("id", id);
    await say(id, sessionId, "Hej", 1000);
    const f = fakes(doc, (input) => ({ items: input.items, topics: [] }));
    // The v1 render (planRender) runs without a planner: the fake throws if a topic planner was passed.
    f.deps.render = async (_a, _m, rows, _d, _r, header, format) => {
      expect(format).toBeUndefined();
      expect(header).toBe("LIVE · uppdaterad 18:31");
      return { status: "ok", rows, headerRendered: null };
    };
    expect(await tick.runTick(id, { final: false }, f.deps)).toBe("ok");
    expect(f.calls[0].topics).toBeUndefined();
    expect(f.calls[0].ownLines).toBeUndefined();
  });
});
