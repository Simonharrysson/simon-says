import { join } from "node:path";
import type { BetaMessage, BetaMessageStreamParams } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { describe, expect, it } from "vitest";
import type { NotesClient } from "@/lib/notes/engine";
import { agendaTabText, loadExpected, loadLines, runReplay } from "./notes-run";

// Agenda-mode replay with a fake client (no API): what each notes call received is recorded.

const dir = join("fixtures", "notes");
const lines = loadLines(join(dir, "veckomote-b.jsonl"));
const expected = loadExpected(join(dir, "veckomote-b.expected.json"));

const message = (text: string): BetaMessage =>
  ({
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    model: "claude-opus-5-5",
    usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  }) as unknown as BetaMessage;

function fake() {
  const notes: string[][] = [];
  const client: NotesClient = {
    beta: {
      messages: {
        stream: (body: BetaMessageStreamParams) => ({
          finalMessage: async () => {
            const content = (body.messages[0].content as { text: string }[]).map((b) => b.text);
            notes.push(content);
            return message('{"ops":[]}');
          },
        }),
      },
    },
  };
  return { client, notes };
}

describe("agenda replay", () => {
  it("reads the fixture's agenda with its roles; the carried tasks are items from the start", async () => {
    const f = fake();
    const r = await runReplay({ lines, expected, tickMs: 45_000, agenda: true, client: f.client });
    const all = f.notes.flat().join("\n");
    expect(all).toContain("Från förra veckan · followup");
    expect(r.totalUsd).toBeCloseTo(r.log.reduce((s, t) => s + t.usage.usd, 0));
    // The carried tasks are in the items from the start, and in the tab as our own lines.
    expect(r.items.filter((i) => i.carried).map((i) => i.id)).toEqual(["c1", "c2", "c3", "c4"]);
  });

  it("makes no call on a tick without new lines", async () => {
    const sparse = [lines[0], { ...lines[1], startMs: 200_000 }];
    const f = fake();
    const r = await runReplay({ lines: sparse, expected, tickMs: 45_000, agenda: true, client: f.client });
    expect(r.log.filter((t) => t.skipped === "idle").length).toBeGreaterThan(0);
  });
});

describe("docless replay (PR D: the in-app document path)", () => {
  it("no Doc text: the agenda keeps its items and roles, but no human text under them and no notes tab", async () => {
    const sub = (expected.agenda?.items ?? []).flatMap((a) => a.sub ?? []).find((t) => t.trim().length > 3);
    const withDoc = fake();
    await runReplay({ lines, expected, tickMs: 45_000, agenda: true, client: withDoc.client, maxTicks: 1 });
    const docless = fake();
    const r = await runReplay({ lines, expected, tickMs: 45_000, agenda: true, docless: true, client: docless.client, maxTicks: 1 });
    const all = docless.notes.flat().join("\n");
    expect(all).toContain("Från förra veckan · followup");
    if (sub) {
      expect(withDoc.notes.flat().join("\n")).toContain(sub);
      expect(all).not.toContain(sub);
    }
    // The carried tasks are still the items they start from.
    expect(r.items.filter((i) => i.carried).map((i) => i.id)).toEqual(["c1", "c2", "c3", "c4"]);
  });
});

describe("agendaTabText", () => {
  it("lists the agenda lines, then our items as the renderer writes them (owner as role)", () => {
    const { text, ownLines } = agendaTabText(expected, [
      { id: "n1", section: "action", text: "Boka banan", owner: "Fatima Rahimi", due: "fredag", anchor: "ag-4" },
      { id: "n2", section: "decision", text: "Köp bollar", anchor: "ag-5" },
    ]);
    expect(ownLines).toEqual(["☐ Eventansvarig: Boka banan (fredag).", "✓ Köp bollar."]);
    expect(text.split("\n").slice(0, 3)).toEqual(["Godkänn dagordning", "Från förra veckan", "Kommande event"]);
    expect(text).toContain("Prova-på-kväll för nybörjare");
  });
});

describe("styrelse-ekdala (C2): the replay runs as a Styrelseprotokoll", () => {
  const styrelse = loadExpected(join(dir, "styrelse-ekdala.expected.json"));
  const styrelseLines = loadLines(join(dir, "styrelse-ekdala.jsonl"));

  it("the tail carries the §-numbered decision note", async () => {
    const f = fake();
    const r = await runReplay({ lines: styrelseLines, expected: styrelse, tickMs: 45_000, agenda: true, client: f.client });
    const tail = f.notes[0].at(-1)!;
    expect(tail).toContain("Format: Styrelseprotokoll");
    expect(tail).toContain("§-numbered board minutes");
    // No followup item in Styrelseprotokoll (R-C1): nothing carried.
    expect(r.items.filter((i) => i.carried)).toEqual([]);
    expect(tail).toContain("Föregående protokoll · other");
  });

  it("decisions render once as '✓ <sentence>' (no 'Beslut:' label, never doubled)", () => {
    const { ownLines } = agendaTabText(styrelse, [{ id: "n1", section: "decision", text: "Att anta den reviderade budgeten för 2027", anchor: "ag-8" }]);
    expect(ownLines).toEqual(["✓ Att anta den reviderade budgeten för 2027."]);
  });
});
