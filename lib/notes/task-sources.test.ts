import type { BetaMessage, BetaMessageStreamParams } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NoteItemRow } from "@/lib/db/types";
import { formatItem, toNotesItem } from "@/lib/docs/notes";
import { expandCopies, formatLine } from "@/lib/docs/format-render";
import { STYRELSEPROTOKOLL } from "@/lib/formats/standard";
import { buildTranscript, type SegmentRead } from "@/lib/meetings/tick";
import { updateNotes, type NotesClient } from "@/lib/notes/engine";
import { addToIndex, formatSaidAt, segmentKey, type SourceIndex } from "@/lib/notes/sources";
import { applyTaskAnswers, markPlaceholders } from "@/lib/notes/tasks";
import { doclessRows } from "@/lib/privat/docless";
import { FIXTURE_LINES, toSegments } from "@/lib/testmeeting/fixture";

// Source moments for tasks (0069), replayed: the Testmöte's fictional board meeting goes through
// the real notes engine path (buildTranscript → updateNotes → applyOps) tick by tick, with a fake
// Claude that cites the transcript lines it was sent, then through the rows the tick stores
// (renderedRows via doclessRows; the format layout's tasks copies; the Avsluta answers; the final
// pass's tidy-up). No paid call. Every task must end up with segment ids of THIS meeting's sent
// lines and the moment of the first, like a decision.

const SESSION = "el-test-1";
const MEETING = "00000000-0000-4000-8000-000000000001";
const TICK_MS = 45_000;

const segments: SegmentRead[] = toSegments(FIXTURE_LINES, SESSION).map((s) => ({
  el_session_id: s.elSessionId,
  segment_index: s.segmentIndex,
  run_index: s.runIndex,
  speaker: s.speaker,
  text: s.text,
  start_ms: s.startMs,
  tick_no: Math.floor(s.startMs / TICK_MS) + 1,
  transcript_written_at: null,
}));
const keys = new Map(segments.map((s) => [segmentKey(s), s.start_ms]));
const transcript = buildTranscript(segments, [{ id: SESSION, started_at: "2026-11-28T18:00:00.000Z" }], []);

/** The fake Claude's script: what it notes when a line saying it is in the newest block. */
const SCRIPT: { find: RegExp; op: Record<string, unknown> }[] = [
  { find: /Då bestämmer vi det: vårstädningen/i, op: { op: "add", section: "decision", text: "Vårstädningen blir lördag 12 april" } },
  // A task added when it is said, cited.
  { find: /jag bokar containern/i, op: { op: "add", section: "action", text: "Boka container till vårstädningen", owner: "Leila Nasser", due: "före 1 mars" } },
  { find: /skickar jag ut fakturorna/i, op: { op: "add", section: "action", text: "Skicka ut fakturorna för medlemsavgiften", owner: "Jonas Holm" } },
  { find: /Jag tar kontakten med Marinservice/i, op: { op: "add", section: "action", text: "Ringa Marinservice och beställa motorn", owner: "Karin Ek" } },
  { find: /I can do the English version/i, op: { op: "add", section: "action", text: "Engelsk version av nyhetsbrevet", owner: "Daniel Brooks" } },
];

/** The newest block's lines as `[HH:MM:SS] label: text`. */
const lastBlock = (body: BetaMessageStreamParams) => {
  const content = body.messages[0].content as { type: string; text: string }[];
  const blocks = content.filter((b) => b.type === "text" && b.text.startsWith("<transcript tick="));
  return blocks.at(-1)?.text ?? "";
};

function reply(ops: unknown[]): BetaMessage {
  return {
    id: "msg",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [{ type: "text", text: JSON.stringify({ ops }), citations: null }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  } as unknown as BetaMessage;
}

/** The tail (the request's last text block). */
const tailOf = (body: BetaMessageStreamParams) => (body.messages[0].content as { text: string }[]).at(-1)!.text;

/**
 * Cites the bracket time of the line it read; the final pass tidies (rewrites a task, adds a due)
 * without citing. `lazy`: adds tasks WITHOUT "src" (what a real run showed: decisions linked,
 * tasks not), and cites an item only when the tail marks it "no_src", from the whole transcript.
 */
function fakeClaude(final: boolean, items: { id: string; section: string; text: string }[], lazy = false): NotesClient {
  const stream = vi.fn((body: BetaMessageStreamParams) => ({
    finalMessage: async () => {
      if (lazy) {
        const tail = tailOf(body);
        const marked = [...tail.matchAll(/^\{"id":"(n\d+)".*"no_src":true\}$/gm)].map((m) => m[1]);
        const all = (body.messages[0].content as { text: string }[]).map((b) => b.text).join("\n").split("\n");
        const cites = marked.flatMap((id) => {
          const item = items.find((i) => i.id === id);
          const hit = item && SCRIPT.find((x) => x.op.text === item.text);
          const line = hit && all.find((l) => hit.find.test(l));
          const time = line && /^\[(\d{2}:\d{2}:\d{2})\]/.exec(line)?.[1];
          return time ? [{ op: "change", id, src: [time] }] : [];
        });
        if (cites.length) expect(tail).toContain('Items marked "no_src" have no "src" yet');
        if (final) return reply(cites);
        const adds: unknown[] = [];
        let n = 100;
        for (const line of lastBlock(body).split("\n")) {
          const hit = SCRIPT.find((x) => x.find.test(line));
          if (hit) adds.push({ ...hit.op, id: `n${n++}` });
        }
        return reply([...cites, ...adds]);
      }
      if (final) {
        const container = items.find((i) => i.section === "action" && /container/i.test(i.text));
        const invoices = items.find((i) => i.section === "action" && /faktur/i.test(i.text));
        return reply([
          ...(container ? [{ op: "change", id: container.id, text: "Boka en större container till vårstädningen" }] : []),
          ...(invoices ? [{ op: "change", id: invoices.id, due: "senast 31 januari" }] : []),
        ]);
      }
      const ops: unknown[] = [];
      let n = 100;
      for (const line of lastBlock(body).split("\n")) {
        const time = /^\[(\d{2}:\d{2}:\d{2})\]/.exec(line)?.[1];
        const hit = time && SCRIPT.find((s) => s.find.test(line));
        if (hit) ops.push({ ...hit.op, id: `n${n++}`, src: [time] });
      }
      return reply(ops);
    },
  }));
  return { beta: { messages: { stream } } };
}

/** One meeting through every tick and the final pass; `layout` picks how the rows are stored. */
async function replay(layout: "v1" | "format", lazy = false): Promise<NoteItemRow[]> {
  let rows: NoteItemRow[] = [];
  let nextId: string | undefined;
  const ticks = transcript.blocks.length;
  for (let t = 1; t <= ticks + 1; t++) {
    const final = t > ticks;
    const send = transcript.blocks.slice(0, Math.min(t, ticks));
    const sources = transcript.sources.slice(0, send.length).reduce<SourceIndex>((index, lines) => addToIndex(index, lines), new Map());
    const items = rows.filter((r) => !r.copy_of && !r.id.endsWith("-t")).map(toNotesItem);
    const out = await updateNotes(
      {
        orgName: "Exempelföreningen",
        transcriptBlocks: send,
        speakerNames: transcript.speakerNames,
        notesTabText: "",
        items: markPlaceholders(items, "require"),
        locked: [],
        deletedIds: [],
        final,
        nextId,
        sources,
      },
      { client: fakeClaude(final, items, lazy) },
    );
    expect(out.failure).toBeNull();
    nextId = out.nextId;
    let desired = out.items;
    // The Avsluta dialog's answers, after Claude's tidy-up (tick.ts).
    if (final && !lazy) desired = applyTaskAnswers(desired, [{ id: desired.find((i) => /English|Engelsk/i.test(i.text))!.id, doneWhen: "utskicket är översatt" }]);
    if (layout === "format") desired = expandCopies(desired, rows, STYRELSEPROTOKOLL);
    rows = doclessRows(MEETING, rows, desired);
  }
  return rows;
}

afterEach(() => vi.restoreAllMocks());

describe("tasks carry their source moment, like decisions (replayed Testmöte, no paid call)", () => {
  for (const layout of ["v1", "format"] as const) {
    it(`${layout}: every task row has valid segment ids of this meeting and the first one's moment`, async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const rows = await replay(layout);
      const tasks = rows.filter((r) => r.section === "action" && !r.copy_of && !r.id.endsWith("-t"));
      const decisions = rows.filter((r) => r.section === "decision");
      expect(tasks).toHaveLength(4);
      expect(decisions).toHaveLength(1);
      for (const r of [...tasks, ...decisions]) {
        expect(r.source_segment_ids?.length, r.text).toBeGreaterThan(0);
        for (const id of r.source_segment_ids!) expect(keys.has(id), `${r.text}: ${id}`).toBe(true);
        expect(r.said_at_ms).toBe(keys.get(r.source_segment_ids![0]));
      }
      // The task said at 02:30 ("Ja, jag bokar containern") keeps that moment through the final pass's rewrite.
      const container = tasks.find((r) => /container/i.test(r.text))!;
      expect(container.text).toMatch(/större/);
      expect(formatSaidAt(container.said_at_ms!)).toBe("02:30");
      // The Doc line says it too (" (02:30)"), in either layout.
      const line = layout === "v1" ? formatItem(toNotesItem(container)) : formatLine(toNotesItem(container), { profile: STYRELSEPROTOKOLL, ownerLabel: (o) => o });
      expect(line).toContain("(02:30)");
      if (layout === "format") {
        // The tasks-section copy points at the same moment.
        const copy = rows.find((r) => r.id === `${container.id}-t`)!;
        expect(copy.source_segment_ids).toEqual(container.source_segment_ids);
      }
    });
  }

  it("a task added without \"src\" is marked no_src in the next tail and gets its moment from a later citation", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const rows = await replay("v1", true);
    const tasks = rows.filter((r) => r.section === "action");
    expect(tasks).toHaveLength(4);
    for (const r of tasks) {
      expect(r.source_segment_ids?.length, r.text).toBeGreaterThan(0);
      for (const id of r.source_segment_ids!) expect(keys.has(id), `${r.text}: ${id}`).toBe(true);
      expect(r.said_at_ms).toBe(keys.get(r.source_segment_ids![0]));
    }
    // Stored rows never carry the tail-only marker.
    expect(JSON.stringify(rows)).not.toContain("noSrc");
  });

  it("a forged or unknown time on a no_src task gives no link, never a wrong one", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const task = { id: "n1", section: "action" as const, text: "Boka container", owner: "Leila Nasser" };
    const sources = transcript.sources.reduce<SourceIndex>((index, lines) => addToIndex(index, lines), new Map());
    const client: NotesClient = { beta: { messages: { stream: () => ({ finalMessage: async () => reply([{ op: "change", id: "n1", src: ["09:59:59", "other-meeting:1:0"] }]) }) } } };
    const out = await updateNotes(
      { orgName: "Exempelföreningen", transcriptBlocks: transcript.blocks, speakerNames: {}, notesTabText: "", items: [task], locked: [], deletedIds: [], final: false, sources },
      { client },
    );
    expect(out.items[0].sources).toBeUndefined();
    expect(out.items[0].noSrc).toBeUndefined();
  });
});
