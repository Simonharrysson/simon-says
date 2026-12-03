import { join } from "node:path";
import type { BetaMessage, BetaMessageStreamParams } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { describe, expect, it } from "vitest";
import type { NotesClient } from "@/lib/notes/engine";
import type { NotesItem } from "@/lib/notes/schema";
import { checkExpected, loadExpected, loadLines, runReplay, score, scorePasses, topicTabText, type Expected } from "./notes-run";

// Topic mode of the notes eval (Standard's topic Doc, lib/notes/topics.ts): the replay sends
// topics, and the topic bars score where things landed. No API: a fake client.

const dir = join("fixtures", "notes");

const message = (text: string): BetaMessage =>
  ({
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    model: "claude-opus-5-5",
    usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  }) as unknown as BetaMessage;

describe("topic replay", () => {
  it("sends the topics prompt and keeps the topics Claude started from tick to tick", async () => {
    const lines = loadLines(join(dir, "standard-klubb.jsonl"));
    const expected = loadExpected(join(dir, "standard-klubb.expected.json"));
    const bodies: BetaMessageStreamParams[] = [];
    let n = 0;
    const client: NotesClient = {
      beta: {
        messages: {
          stream: (body: BetaMessageStreamParams) => ({
            finalMessage: async () => {
              bodies.push(body);
              n++;
              const ops =
                n === 1
                  ? [{ op: "add", id: "n1", section: "note", topic: "Open day", text: "Sunday 15 March, 10 to 4." }]
                  : n === 2
                    ? [{ op: "add", id: "n2", section: "decision", topic: "ag-1", text: "Open day on Sunday 15 March." }]
                    : [];
              return message(JSON.stringify({ ops }));
            },
          }),
        },
      },
    };
    const r = await runReplay({ lines, expected, tickMs: 45_000, maxTicks: 3, topics: true, client });
    expect(r.topics).toEqual([{ key: "ag-1", label: "Open day" }]);
    expect(r.items.map((i) => i.anchor)).toEqual(["ag-1", "ag-1"]);
    const tail = (bodies[2].messages[0].content as { text: string }[]).at(-1)!.text;
    expect(tail).toContain("<topics>\nag-1 · Open day\n</topics>");
    // Our own lines (heading, fact, decision) are not a person's text in the tab Claude reads.
    expect(tail).not.toContain("– Sunday 15 March");
    expect(String(bodies[0].system)).toContain('"topic"');
  });

  it("topicTabText: the topic Doc as rendered, our lines listed as our own", () => {
    const items: NotesItem[] = [
      { id: "n1", section: "attendees", text: "Lena Vogel" },
      { id: "n2", section: "note", text: "Sunday 15 March", anchor: "ag-1" },
      { id: "n3", section: "action", text: "Make the poster", owner: "Lena Vogel", anchor: "ag-1" },
    ];
    const { text, ownLines } = topicTabText(items, [{ key: "ag-1", label: "Open day" }], [{ line: "Own line" }]);
    expect(text.split("\n")).toEqual([
      "LIVE · uppdaterad –",
      "Närvarande: Lena Vogel",
      "Open day",
      "– Sunday 15 March.",
      "☐ Lena Vogel: Make the poster.",
      "Att göra",
      "☐ Lena Vogel: Make the poster.",
      "Own line",
    ]);
    expect(ownLines).not.toContain("Own line");
    expect(ownLines).toContain("Open day");
  });
});

describe("topic bars", () => {
  const expected: Expected = {
    topics: {
      min: 2,
      max: 3,
      expect: [
        { key: "T1", text: "Open day: Sunday 15 March.", match: [["open day", "poster*"]] },
        { key: "T2", text: "Ropes: up to 12 500 kr.", match: [["rope*"]] },
        { key: "T3", text: "Optional extra", match: [["extra"]], optional: true },
      ],
    },
    decisions: [{ key: "D1", text: "Open day on Sunday 15 March", match: [["15 march"]], topic: "T1" }],
    action_items: [{ key: "A1", text: "Order the ropes", match: [["order*"], ["rope*"]], topic: "T2" }],
  };
  const topics = [
    { key: "ag-1", label: "Open day" },
    { key: "ag-2", label: "Gear budget" },
  ];
  const good: NotesItem[] = [
    { id: "n1", section: "note", text: "Families come on Sundays.", anchor: "ag-1" },
    { id: "n2", section: "decision", text: "Open day on Sunday 15 March.", anchor: "ag-1" },
    { id: "n3", section: "note", text: "Three ropes past retirement.", anchor: "ag-2" },
    { id: "n4", section: "action", text: "Order the ropes", owner: "Marcus", anchor: "ag-2" },
  ];

  it("pass: the talking points are found (heading or facts), every line under one, items under the right one", () => {
    const s = score(good, expected, [], topics);
    expect(s.topics).toEqual({ count: 2, problems: [] });
    expect(s.placement).toEqual({ ok: 2, total: 2 });
    expect(scorePasses(s)).toBe(true);
  });

  it("fail: a decision under the wrong topic, a line without a topic, a missing point, too many facts", () => {
    const wrong = good.map((i) => (i.id === "n2" ? { ...i, anchor: "ag-2" } : i));
    expect(score(wrong, expected, [], topics).placement).toEqual({ ok: 1, total: 2 });
    expect(scorePasses(score(wrong, expected, [], topics))).toBe(false);

    const loose = [...good, { id: "n5", section: "note" as const, text: "Loose fact." }];
    expect(score(loose, expected, [], topics).topics?.problems[0]).toMatch(/without a topic/);

    const oneTopic = good.filter((i) => i.anchor === "ag-1");
    expect(score(oneTopic, expected, [], topics).topics?.problems).toEqual(expect.arrayContaining(["1 talking points in the final notes, want 2–3", "T2 missing: Ropes: up to 12 500 kr."]));

    const facts = [1, 2, 3, 4].map((k): NotesItem => ({ id: `f${k}`, section: "note", text: `Fact ${k}.`, anchor: "ag-1" }));
    const s = score([...good, ...facts], expected, [], topics);
    expect(s.terse?.maxPerItem).toBe(5);
    expect(scorePasses(s)).toBe(false);
    // Live too: a 4th fact under one topic in any tick fails the bar.
    const live = score(good, expected, [{ atMs: 90_000, items: [...good, ...facts.slice(0, 3)] }], topics);
    expect(live.terse?.problems[0]).toMatch(/note lines under ag-1 live/);
  });

  it("checkExpected: topic keys must exist; topics never with an agenda or points", () => {
    expect(checkExpected(expected)).toEqual([]);
    expect(checkExpected({ ...expected, decisions: [{ ...expected.decisions![0], topic: "T9" }] })).toEqual(["D1: topic T9 is not in topics.expect"]);
    expect(checkExpected({ decisions: [{ key: "D", text: "x", match: [["x"]], topic: "T1" }] })).toEqual(["a topic needs topics"]);
    expect(checkExpected({ ...expected, points: { min: 1, max: 2 } })).toContain("topics replace points (Diskuterat) in topic mode");
  });

  it("the topic fixtures pass their own check", () => {
    for (const name of ["standard-kafe", "standard-klubb"]) expect(checkExpected(loadExpected(join(dir, `${name}.expected.json`)))).toEqual([]);
  });
});

// Eval run 2026-12-03 (standard-klubb, $0.64): 10 ticks, the final notes only the four attendees
// and the first "now"; every later op dropped, no "src" ever cited, "now" never changed. The saved
// log keeps the accepted ops only (tick 1 below, recorded). The later answers are reconstructed from
// what the log does show (1–2 small dropped ops per tick, 10 in the final pass): an "add" that only
// names a talking point, waiting for a key the server never gives (the prompt said keys come from
// the server). Since then the prompt says no such op exists, and one is never a rejected op.
describe("regression: the topic deadlock (eval 2026-12-03)", () => {
  const TICK1 = {
    ops: [
      { op: "add", id: "n1", section: "attendees", text: "Tom Reeves" },
      { op: "add", id: "n2", section: "attendees", text: "Priya Shah" },
      { op: "add", id: "n3", section: "attendees", text: "Lena Vogel" },
      { op: "add", id: "n4", section: "attendees", text: "Marcus Doyle" },
      { op: "add", id: "n5", section: "now", text: "Starting with the open day, led by Lena" },
    ],
  };
  const TICK2 = {
    ops: [
      { op: "add", id: "n6", topic: "Open day" },
      { op: "add", id: "n7", section: "decision", text: "Open day on Sunday 15 March, 10 to 4", src: ["00:02:03"] },
      { op: "add", id: "n8", section: "action", text: "Make the open day poster", owner: "Lena Vogel", due: "next Friday" },
      { op: "change", id: "n5", text: "Safety: a near miss last Thursday" },
    ],
  };
  const TICK3 = { ops: [{ op: "add", id: "n9", topic: "Safety" }] };

  it("an op that only names a talking point is not dropped: the items after it go under it", async () => {
    const lines = loadLines(join(dir, "standard-klubb.jsonl"));
    const expected = loadExpected(join(dir, "standard-klubb.expected.json"));
    const answers = [TICK1, TICK2, TICK3];
    let n = 0;
    const client: NotesClient = {
      beta: { messages: { stream: () => ({ finalMessage: async () => message(JSON.stringify(answers[n++] ?? { ops: [] })) }) } },
    };
    const r = await runReplay({ lines, expected, tickMs: 45_000, maxTicks: 3, topics: true, client });
    expect(r.log.map((t) => t.dropped)).toEqual([0, 0, 0]);
    expect(r.topics).toEqual([{ key: "ag-1", label: "Open day" }]);
    expect(r.items.filter((i) => i.anchor === "ag-1").map((i) => i.section)).toEqual(["decision", "action"]);
    expect(r.items.find((i) => i.section === "now")?.text).toBe("Safety: a near miss last Thursday");
    // The raw answer is kept in the log now, so a dropped op can be read after a run.
    expect(r.log[1].raw).toContain('"topic":"Open day"');
  });

  it("the prompt says there is no topic-creating op and never to wait for a key", async () => {
    const { TOPICS_SYSTEM_PROMPT } = await import("@/lib/notes/prompt");
    expect(TOPICS_SYSTEM_PROMPT).toContain("There is no operation that creates a talking point by itself, and you never wait for one");
    expect(TOPICS_SYSTEM_PROMPT).not.toContain("given by the server");
  });
});

// Re-run 2026-12-03 ($0.75): max_tokens at 16 000 output tokens (~$0.32 a tick) and a refusal. The
// run stopped at the budget before any file was written, so no raw answer exists to replay; these
// guard the cost instead, and every tick is now written as it happens (notes-eval: <tag>.ticks.jsonl).
describe("runaway guards (eval 2026-12-03)", () => {
  it("topic mode caps a live tick's output at MAX_TOKENS_TOPICS; the final pass and v1 keep 16 000", async () => {
    const { buildRequest, MAX_TOKENS_TOPICS } = await import("@/lib/notes/engine");
    const base = { orgName: "X", transcriptBlocks: ["[00:00] S1-speaker_0: Hej"], speakerNames: {}, notesTabText: "", items: [], locked: [], deletedIds: [], final: false };
    expect(buildRequest({ ...base, topics: [] }).max_tokens).toBe(MAX_TOKENS_TOPICS);
    expect(MAX_TOKENS_TOPICS).toBeLessThanOrEqual(4_000);
    expect(buildRequest(base).max_tokens).toBe(16_000);
    // The final pass (review 2026-12-03) rewrites the whole meeting: it keeps the full cap.
    expect(buildRequest({ ...base, topics: [], final: true }).max_tokens).toBe(16_000);
  });

  it("a replay stops after two ticks without a usable answer (max_tokens, refusal), and keeps their raw text", async () => {
    const lines = loadLines(join(dir, "standard-klubb.jsonl"));
    const expected = loadExpected(join(dir, "standard-klubb.expected.json"));
    let calls = 0;
    const cut = (stop: string): BetaMessage => ({ ...message('{"ops":[{"op":"add","id":"n1","section":"note","text":"a a a'), stop_reason: stop }) as BetaMessage;
    const client: NotesClient = {
      beta: { messages: { stream: () => ({ finalMessage: async () => (calls++ === 0 ? cut("max_tokens") : cut("refusal")) }) } },
    };
    const r = await runReplay({ lines, expected, tickMs: 45_000, topics: true, client, maxFailedTicks: 2 });
    expect(calls).toBe(2);
    expect(r.log.map((t) => t.stop)).toEqual(["max_tokens", "refusal"]);
    expect(r.log[0].raw).toContain('"text":"a a a');
  });
});

// Diagnostic run 2026-12-03 ($0.038, standard-kafe): the cause. Structured outputs emit properties in
// schema order (required first, then optional in schema order), and `topic` was last in
// TOPIC_OPS_JSON_SCHEMA. The model writes `topic` right after `section` (as the prompt's examples
// do), after which `text` can no longer follow: the grammar masks `","` and the model loops inside
// the string until refusal (reasoning_extraction) or max_tokens. The same trap made the first run's
// "topic-only" ops (the deadlock above): `{"op":"add","id":…,"topic":…}` closed with no text.
describe("regression: the topic loop (diagnostic run 2026-12-03)", () => {
  /** Tick 2's raw answer, exactly as recorded (stop=refusal, 1 535 output tokens). */
  const LOOP = '{"ops":[{"op":"add","id":"n5","section":"note","topic":"Sommarbemanning' + "'" + ",''".repeat(1498) + ",'";
  const TICK1 = {
    ops: [
      { op: "add", id: "n1", section: "attendees", text: "Karin Ek" },
      { op: "add", id: "n2", section: "attendees", text: "Samir Haddad" },
      { op: "add", id: "n3", section: "attendees", text: "Josefin Berg" },
      { op: "add", id: "n4", section: "now", text: "Sommarbemanning: två slutar i maj, tunt på helgerna" },
    ],
  };
  const replay = async (answers: BetaMessage[]) => {
    const lines = loadLines(join(dir, "standard-kafe.jsonl"));
    const expected = loadExpected(join(dir, "standard-kafe.expected.json"));
    let n = 0;
    const client: NotesClient = {
      beta: { messages: { stream: () => ({ finalMessage: async () => answers[n++] ?? message('{"ops":[]}') }) } },
    };
    return runReplay({ lines, expected, tickMs: 45_000, maxTicks: answers.length, topics: true, client, maxFailedTicks: 2 });
  };

  it("the topic schema puts `topic` right after `section`, so `text` can still follow it", async () => {
    const { TOPIC_OPS_JSON_SCHEMA, OPS_JSON_SCHEMA } = await import("@/lib/notes/schema");
    const items = TOPIC_OPS_JSON_SCHEMA.properties.ops.items;
    expect(Object.keys(items.properties)).toEqual(["op", "id", "section", "topic", "text", "owner", "due", "done_when", "src"]);
    expect(items.required).toEqual(["op", "id"]);
    // v1's schema is untouched (no topic).
    expect(Object.keys(OPS_JSON_SCHEMA.properties.ops.items.properties)).not.toContain("topic");
    // The prompt's examples write the keys in the order the grammar emits them.
    const { TOPICS_SYSTEM_PROMPT } = await import("@/lib/notes/prompt");
    const order = Object.keys(items.properties);
    for (const ex of TOPICS_SYSTEM_PROMPT.match(/\{"op":"add"[^}]*\}/g) ?? []) {
      const keys = [...ex.matchAll(/"(\w+)"\??:/g)].map((m) => m[1]);
      expect(keys).toEqual([...keys].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
    }
  });

  it("the recorded looping answer is a failed tick: no items, no topic", async () => {
    const r = await replay([message(JSON.stringify(TICK1)), { ...message(LOOP), stop_reason: "refusal" } as BetaMessage]);
    expect(r.log.map((t) => t.stop)).toEqual(["end_turn", "refusal"]);
    expect(r.log[1].raw).toBe(LOOP);
    expect(r.topics).toEqual([]);
    expect(r.items.filter((i) => i.anchor)).toEqual([]);
  });

  it("the same garbage topic in a well-formed answer is rejected, never made a heading", async () => {
    const garbage = "Sommarbemanning'" + ",''".repeat(20);
    const tick2 = {
      ops: [
        { op: "add", id: "n5", section: "note", topic: garbage, text: "Två slutar i maj" },
        { op: "add", id: "n6", section: "note", topic: "Ett ämne som är alldeles för långt för att vara en rubrik", text: "x" },
        { op: "add", id: "n7", section: "decision", topic: "Sommarbemanning", text: "Josefin frågar två extra till helgerna" },
      ],
    };
    const r = await replay([message(JSON.stringify(TICK1)), message(JSON.stringify(tick2))]);
    expect(r.log[1].dropped).toBe(2);
    expect(r.topics).toEqual([{ key: "ag-1", label: "Sommarbemanning" }]);
    expect(r.items.filter((i) => i.anchor).map((i) => i.text)).toEqual(["Josefin frågar två extra till helgerna"]);
  });
});
