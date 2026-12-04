import { describe, expect, it } from "vitest";
import { DASH, formatLine } from "@/lib/docs/format-render";
import { TOPIC_TASKS_TITLE } from "@/lib/docs/sections";
import { infoRows } from "@/lib/document/model";
import { skeletonBlocks } from "@/lib/formats/skeleton";
import { ARSMOTE, ENKEL, STYRELSEPROTOKOLL, TOM, VECKOMOTE } from "@/lib/formats/standard";
import type { FormatProfile } from "@/lib/formats/schema";
import {
  DECISION_MARK,
  FACT_MARK,
  NOTES_LAYOUT,
  TASK_MARK,
  TOM_KEY,
  cardShowsTemplates,
  initialTemplate,
  lastTemplateMeeting,
  parseTemplateParam,
  plannedStart,
  previewBlocks,
  previewDocument,
  startOffer,
  startTemplates,
  templateParam,
  type PreviewBlock,
} from "./start-preview";

const texts = (blocks: PreviewBlock[], type: PreviewBlock["type"]) =>
  blocks.filter((b): b is Extract<PreviewBlock, { text: string }> => b.type === type && "text" in b).map((b) => b.text);

const ID_A = "00000000-0000-4000-8000-00000000000a";
const ID_B = "00000000-0000-4000-8000-00000000000b";

describe("previewBlocks: Standard (the topic Doc)", () => {
  const blocks = previewBlocks({ profile: ENKEL, date: "2026-12-02" });

  it("starts with a small header: the date and who was there", () => {
    expect(blocks.slice(0, 2)).toEqual([
      { type: "field", label: "Datum", value: "2026-12-02" },
      { type: "field", label: "Närvarande", value: "" },
    ]);
  });

  it("shows placeholder topic headings, each with a line or two under it", () => {
    const topicAt = blocks.flatMap((b, i) => (b.type === "topic" ? [i] : []));
    expect(topicAt.length).toBeGreaterThanOrEqual(2);
    for (const at of topicAt) {
      const under: PreviewBlock[] = [];
      for (const b of blocks.slice(at + 1)) {
        if (b.type !== "placeholder") break;
        under.push(b);
      }
      expect(under.length).toBeGreaterThanOrEqual(1);
      expect(under.length).toBeLessThanOrEqual(4);
      // Facts first (≤ 3), then ✓ decisions, then ☐ tasks: the Doc's order under a topic.
      const rank = (b: PreviewBlock) => (b.type === "placeholder" ? (b.mark === FACT_MARK ? 0 : b.mark === DECISION_MARK ? 1 : 2) : -1);
      expect(under.map(rank)).toEqual([...under.map(rank)].sort());
      expect(under.filter((b) => rank(b) === 0).length).toBeLessThanOrEqual(3);
    }
  });

  it("closes with Att göra only because a talking point holds a task, and it holds exactly those tasks (the Doc's lazy rule)", () => {
    const at = blocks.findIndex((b) => b.type === "heading");
    const tasksUnderTopics = blocks.slice(0, at).filter((b) => b.type === "placeholder" && b.mark === TASK_MARK);
    expect(tasksUnderTopics.length).toBeGreaterThan(0);
    expect(texts(blocks, "heading")).toEqual([TOPIC_TASKS_TITLE]);
    expect(blocks.slice(at + 1)).toEqual(tasksUnderTopics);
    expect(at).toBeGreaterThan(blocks.findLastIndex((b) => b.type === "topic"));
  });

  it("has no fixed v1 section and no format agenda (no Beslut, Diskuterat, Pågår nu)", () => {
    const words = blocks.flatMap((b) => ("text" in b ? [b.text] : "label" in b ? [b.label] : []));
    for (const gone of ["Beslut", "Diskuterat", "Pågår nu"]) expect(words).not.toContain(gone);
    expect(blocks.some((b) => b.type === "item" || b.type === "title")).toBe(false);
  });

  it("uses the Doc writer's own marks (formatLine and the fact dash)", () => {
    const ctx = { profile: ENKEL, ownerLabel: (o: string) => o };
    expect(formatLine({ section: "decision", text: "x" }, ctx).startsWith(DECISION_MARK)).toBe(true);
    expect(formatLine({ section: "action", text: "x" }, ctx).startsWith(TASK_MARK)).toBe(true);
    expect(DASH.trim()).toBe(FACT_MARK);
  });
});

describe("previewBlocks: a format (the skeleton Doc)", () => {
  for (const profile of [VECKOMOTE, STYRELSEPROTOKOLL, ARSMOTE, TOM]) {
    it(`${profile.kind}: the same title, headings, items and lines as skeletonBlocks`, () => {
      const skeleton = skeletonBlocks(profile);
      const blocks = previewBlocks({ profile, date: "2026-12-02" });
      const sk = (type: string) => skeleton.filter((b) => b.type === type).map((b) => ("text" in b ? b.text : ""));
      expect(texts(blocks, "title")).toEqual(sk("title"));
      expect(texts(blocks, "heading")).toEqual(sk("heading"));
      expect(texts(blocks, "item")).toEqual(sk("item"));
      expect(texts(blocks, "para")).toEqual(sk("para"));
      // The info table: its labels, Datum and Tid as the start fills them, the rest left empty.
      const fields = blocks.filter((b) => b.type === "field");
      expect(fields.map((f) => f.label)).toEqual(profile.infoTable);
      expect(fields.find((f) => f.label === "Datum")?.value).toBe("2026-12-02");
      expect(fields.find((f) => f.label === "Tid")).toEqual({ type: "field", label: "Tid", value: "", atStart: true });
      if (profile.infoTable?.includes("Närvarande")) expect(fields.find((f) => f.label === "Närvarande")?.value).toBe("");
    });
  }

  it("a prepared agenda: its own items, numbered like the Doc's list", () => {
    const items = [{ label: "Godkänn dagordning" }, { label: "Julfika" }, { label: "Övrigt" }];
    const blocks = previewBlocks({ profile: VECKOMOTE, items, date: "2026-12-03" });
    expect(texts(blocks, "item")).toEqual(skeletonBlocks(VECKOMOTE, { items }).filter((b) => b.type === "item").map((b) => ("text" in b ? b.text : "")));
    expect(blocks.filter((b) => b.type === "item").map((b) => (b.type === "item" ? b.number : null))).toEqual([1, 2, 3]);
  });

  it("§-numbered formats carry § in the text, no list number", () => {
    const blocks = previewBlocks({ profile: STYRELSEPROTOKOLL, date: "2026-12-02" });
    const first = blocks.find((b) => b.type === "item");
    expect(first).toEqual({ type: "item", text: "§1 Mötets öppnande", number: null });
  });

  it("shows the notes layout once (fact, ✓, ☐) under the item loose topics land in (the one catch-all)", () => {
    for (const [profile, other] of [
      [VECKOMOTE, "Övrigt"],
      [STYRELSEPROTOKOLL, "Övriga frågor"],
      [TOM, "Övriga punkter"],
    ] as const) {
      const blocks = previewBlocks({ profile, date: "2026-12-02" });
      expect(blocks.filter((b) => b.type === "item" && /Övrig/.test(b.text))).toHaveLength(1);
      const at = blocks.findIndex((b) => b.type === "item" && b.text.endsWith(other));
      expect(at).toBeGreaterThan(-1);
      expect(blocks.slice(at + 1, at + 4)).toEqual(NOTES_LAYOUT);
      expect(blocks.filter((b) => b.type === "placeholder")).toHaveLength(3);
    }
    expect(NOTES_LAYOUT.map((b) => (b.type === "placeholder" ? b.mark : "?"))).toEqual([null, DECISION_MARK, TASK_MARK]);
  });

  it("a prepared agenda without Övriga punkter: under its first item", () => {
    const blocks = previewBlocks({ profile: VECKOMOTE, items: [{ label: "Julfika" }, { label: "Budget" }], date: "2026-12-03" });
    const first = blocks.findIndex((b) => b.type === "item");
    expect(blocks.slice(first + 1, first + 4)).toEqual(NOTES_LAYOUT);
  });

  it("Tom: near-blank (title, Datum, Tid, one open item), no tasks section or signatures", () => {
    const blocks = previewBlocks({ profile: TOM, date: "2026-12-02" });
    expect(texts(blocks, "title")).toEqual(["Möte"]);
    expect(blocks.filter((b) => b.type === "field")).toEqual([
      { type: "field", label: "Datum", value: "2026-12-02" },
      { type: "field", label: "Tid", value: "", atStart: true },
    ]);
    expect(texts(blocks, "item")).toEqual(["Övriga punkter"]);
    expect(texts(blocks, "para")).toEqual([]);
  });

  it("Datum is the planned day; Tid the planned time when known, else \"when you start\"", () => {
    // Simon's call (2026-12): the card previews the PLANNED meeting. anchorAgenda still writes the
    // real day and start time into the Doc when it starts.
    const timed = previewBlocks({ profile: VECKOMOTE, date: "2026-12-09", time: "12:00" });
    expect(timed.find((b) => b.type === "field" && b.label === "Datum")).toEqual({ type: "field", label: "Datum", value: "2026-12-09" });
    expect(timed.find((b) => b.type === "field" && b.label === "Tid")).toEqual({ type: "field", label: "Tid", value: "12:00" });
    const untimed = previewBlocks({ profile: VECKOMOTE, date: "2026-12-02" });
    expect(untimed.find((b) => b.type === "field" && b.label === "Tid")).toEqual({ type: "field", label: "Tid", value: "", atStart: true });
  });
});

describe("plannedStart", () => {
  const today = "2026-12-03";
  const event = { id: "e1", title: "Rekryteringsmöte", date: "2026-12-09", time: "12:00", now: false };

  it("a calendar meeting on another day: its day and time, not today", () => {
    expect(plannedStart({ kind: "unprepared", event, day: { type: "weekday", weekday: 3 } }, today)).toEqual({ date: "2026-12-09", time: "12:00" });
  });

  it("a prepared agenda: its own day and time (HH:MM)", () => {
    const prepared = { date: "2026-12-10", time: "18:30:00", kind: "veckomote" as const, docUrl: "https://docs.google.com/document/d/x" };
    expect(plannedStart({ kind: "prepared", prepared, event: null, day: { type: "weekday", weekday: 4 } }, today)).toEqual({ date: "2026-12-10", time: "18:30" });
  });

  it("nothing planned (or a new start after one ended): today, no time", () => {
    expect(plannedStart({ kind: "unprepared", event: null, day: null }, today)).toEqual({ date: today, time: null });
    expect(plannedStart({ kind: "ended", meetingId: "m1" }, today)).toEqual({ date: today, time: null });
  });

  it("every template's page carries the same planned day (Standard, Tom, a format)", () => {
    const planned = plannedStart({ kind: "unprepared", event, day: null }, today);
    for (const profile of [ENKEL, TOM, VECKOMOTE, { ...VECKOMOTE, kind: "learned", title: "Protokoll" } as FormatProfile]) {
      const datum = previewBlocks({ profile, ...planned }).find((b) => b.type === "field" && b.label === "Datum");
      expect(datum).toMatchObject({ value: "2026-12-09" });
    }
  });
});

describe("startTemplates", () => {
  const learned: FormatProfile = { ...VECKOMOTE, kind: "learned", title: "Protokoll" };

  it("Enkel default: Standard and Tom", () => {
    const list = startTemplates({ standardName: "Standard", tomName: "Tom", def: { id: null, profile: ENKEL, name: "Enkel" } });
    expect(list.map((t) => t.key)).toEqual(["standard", TOM_KEY]);
    expect(list[0].start).toEqual({ formatKind: "enkel" });
    expect(list[1]).toMatchObject({ name: "Tom", start: { formatKind: "tom" }, profile: TOM });
    expect(list.some((t) => t.isDefault)).toBe(false);
  });

  it("Standard, Tom, the förening's format, then its templates; keys unique", () => {
    const list = startTemplates({
      standardName: "Standard",
      tomName: "Tom",
      def: { id: ID_A, profile: VECKOMOTE, name: "Veckomöte" },
      templates: [
        { id: ID_B, profile: learned, name: "Styrelsemöte" },
        { id: ID_B, profile: learned, name: "dup" },
      ],
    });
    expect(list.map((t) => [t.key, t.name])).toEqual([
      ["standard", "Standard"],
      [TOM_KEY, "Tom"],
      [`f-${ID_A}`, "Veckomöte"],
      [`f-${ID_B}`, "Styrelsemöte"],
    ]);
    expect(list[2]).toMatchObject({ start: { formatProfileId: ID_A }, isDefault: true });
    expect(list[3].isDefault).toBeUndefined();
  });

  it("a default that is one of the templates is listed once, under the template's name, marked default", () => {
    const list = startTemplates({
      standardName: "Standard",
      tomName: "Tom",
      def: { id: ID_B, profile: learned, name: "Ert format (inlärt 26 nov)" },
      templates: [
        { id: ID_A, profile: { ...learned, title: "Årsmöte" }, name: "Årsmöte 2026" },
        { id: ID_B, profile: learned, name: "Styrelsemöte" },
      ],
    });
    expect(list.map((t) => [t.key, t.name])).toEqual([
      ["standard", "Standard"],
      [TOM_KEY, "Tom"],
      [`f-${ID_A}`, "Årsmöte 2026"],
      [`f-${ID_B}`, "Styrelsemöte"],
    ]);
    expect(list.filter((t) => t.isDefault).map((t) => t.key)).toEqual([`f-${ID_B}`]);
    // No two entries that look the same.
    expect(new Set(list.map((t) => t.name)).size).toBe(list.length);
  });

  it("a standard default without a row starts by kind", () => {
    const list = startTemplates({ standardName: "Standard", tomName: "Tom", def: { id: null, profile: STYRELSEPROTOKOLL, name: "Styrelseprotokoll" } });
    expect(list[2]).toMatchObject({ key: "k-styrelseprotokoll", start: { formatKind: "styrelseprotokoll" }, isDefault: true });
  });

  it("Tom as the default is not listed twice", () => {
    const list = startTemplates({ standardName: "Standard", tomName: "Tom", def: { id: null, profile: TOM, name: "Tom" } });
    expect(list.map((t) => t.key)).toEqual(["standard", TOM_KEY]);
    expect(list[1].isDefault).toBe(true);
  });
});

describe("initialTemplate (the picker's default)", () => {
  const list = startTemplates({
    standardName: "Standard",
    tomName: "Tom",
    def: { id: ID_A, profile: VECKOMOTE, name: "Veckomöte" },
    templates: [{ id: ID_B, profile: { ...VECKOMOTE, kind: "learned" }, name: "Ert format" }],
  });

  it("the viewer's last meeting here decides", () => {
    expect(initialTemplate(list, { layout: "v1", format_profile_id: ID_A })).toBe("standard");
    expect(initialTemplate(list, { layout: "format", format_profile_id: ID_B })).toBe(`f-${ID_B}`);
  });

  it("no last meeting (or one in a format no longer offered): the förening's own format", () => {
    expect(initialTemplate(list, null)).toBe(`f-${ID_A}`);
    expect(initialTemplate(list, { layout: "format", format_profile_id: "00000000-0000-4000-8000-0000000000ff" })).toBe(`f-${ID_A}`);
  });

  it("a meeting started from a standard kind (its ensured row): matched by the row's kind", () => {
    const ROW = "00000000-0000-4000-8000-0000000000cc";
    expect(initialTemplate(list, { layout: "format", format_profile_id: ROW, kind: "tom" })).toBe(TOM_KEY);
    // A kind nothing here starts by: the default, never a wrong match.
    expect(initialTemplate(list, { layout: "format", format_profile_id: ROW, kind: "learned" })).toBe(`f-${ID_A}`);
  });

  it("never falls back to Tom just because it is second", () => {
    const plain = startTemplates({ standardName: "Standard", tomName: "Tom", def: { id: null, profile: ENKEL, name: "Enkel" } });
    expect(initialTemplate(plain, null)).toBe("standard");
  });

  it("only Standard: Standard", () => {
    expect(initialTemplate(list.slice(0, 1), null)).toBe("standard");
  });
});

describe("the ?mall= round trip", () => {
  it("parses what templateParam writes", () => {
    expect(parseTemplateParam(templateParam({ start: { formatKind: "enkel" } }))).toEqual({ formatKind: "enkel" });
    expect(parseTemplateParam(TOM_KEY)).toEqual({ formatKind: "tom" });
    expect(parseTemplateParam(templateParam({ start: { formatProfileId: ID_A } }))).toEqual({ formatProfileId: ID_A });
  });

  it("refuses anything else", () => {
    for (const raw of [undefined, "", "k-learned", "k-x", "f-not-an-id", "standard", `f-${ID_A}x`]) expect(parseTemplateParam(raw)).toBeNull();
  });
});

describe("lastTemplateMeeting", () => {
  it("reads the viewer's newest meeting here, never a Testmöte", () => {
    const calls: unknown[][] = [];
    const chain = {
      eq: (...a: unknown[]) => (calls.push(["eq", ...a]), chain),
      order: (...a: unknown[]) => (calls.push(["order", ...a]), chain),
      limit: (n: number) => (calls.push(["limit", n]), "result"),
    };
    const db = { from: (table: "meetings") => (calls.push(["from", table]), { select: (c: string) => (calls.push(["select", c]), chain) }) };
    expect(lastTemplateMeeting(db as unknown as Parameters<typeof lastTemplateMeeting>[0], "org-1", "user-1")).toBe("result");
    expect(calls).toEqual([
      ["from", "meetings"],
      ["select", "layout, format_profile_id"],
      ["eq", "org_id", "org-1"],
      ["eq", "started_by", "user-1"],
      ["eq", "is_test", false],
      ["order", "started_at", { ascending: false }],
      ["limit", 1],
    ]);
  });
});

describe("cardShowsTemplates: every viewer who may start (PR D: the template shapes the Simon Says document)", () => {
  it("admins and members, förening and company alike", () => {
    for (const isAdmin of [true, false]) for (const company of [true, false]) expect(cardShowsTemplates({ isAdmin, company })).toBe(true);
  });
});

describe("startOffer: how each card state offers a new start", () => {
  it("not prepared: the page is the card", () => {
    expect(startOffer("unprepared", true)).toBe("page");
  });
  it("just ended: the recent meeting stays the card, and Starta möte opens the page", () => {
    expect(startOffer("ended", true)).toBe("expand");
  });
  it("without templates: a plain link, never a page", () => {
    expect(startOffer("unprepared", false)).toBe("link");
    expect(startOffer("ended", false)).toBe("link");
  });
  it("a prepared agenda and a docless Företag keep their own start", () => {
    expect(startOffer("prepared", true)).toBe("link");
    expect(startOffer("start", true)).toBe("link");
  });
  it("while a meeting runs: no new start", () => {
    expect(startOffer("live", true)).toBe("none");
    expect(startOffer("ending", true)).toBe("none");
  });
});

describe("previewDocument: the preview as the meeting's own document (read-only)", () => {
  const profileWith = (over: Partial<FormatProfile>): FormatProfile => ({ ...VECKOMOTE, ...over });

  it("Standard: Datum and Närvarande on top, talking points as headings still to come, Att göra with the tasks", () => {
    const doc = previewDocument({ profile: ENKEL, date: "2026-12-02" });
    expect(doc.title).toBeNull();
    // No info table (Enkel): the meeting's own date line and Närvarande, drawn as still to come.
    expect(doc.info).toBeUndefined();
    expect(doc.agendaHeading).toBeUndefined();
    expect(doc.startedAt.slice(0, 10)).toBe("2026-12-02");
    expect(doc.preview).toEqual({ time: null });
    expect(doc.groups.length).toBeGreaterThanOrEqual(2);
    for (const g of doc.groups) {
      expect(g.skeleton).toBeGreaterThan(0);
      expect(g.lines.length).toBeGreaterThan(0);
      expect(g.lines.every((l) => l.skeleton != null && l.text === "")).toBe(true);
    }
    expect(doc.tasks?.label).toBe(TOPIC_TASKS_TITLE);
    const tasks = doc.groups.flatMap((g) => g.lines.filter((l) => l.kind === "task"));
    expect(doc.tasks?.lines.map((l) => l.kind)).toEqual(tasks.map(() => "task"));
    expect(doc.empty).toBe(false);
    expect(doc.fixed).toBeUndefined();
  });

  it("a format: its title, info rows as the start fills them, agenda heading, every item a section, the tasks section", () => {
    const doc = previewDocument({ profile: VECKOMOTE, date: "2026-12-09", time: "12:00" });
    const blocks = previewBlocks({ profile: VECKOMOTE, date: "2026-12-09", time: "12:00" });
    expect(doc.title).toBe(texts(blocks, "title")[0]);
    // The info rows by the meeting's own rule; the day and planned time from the meeting it previews.
    expect(doc.info).toEqual(infoRows(VECKOMOTE.infoTable));
    expect(doc.info?.map((r) => r.label)).toEqual(VECKOMOTE.infoTable?.filter((l) => ["Datum", "Tid", "Närvarande"].includes(l)));
    expect(doc.info?.find((r) => r.label === "Datum")?.field).toBe("date");
    expect(doc.info?.find((r) => r.label === "Tid")?.field).toBe("time");
    expect(doc.startedAt.slice(0, 10)).toBe("2026-12-09");
    expect(doc.preview).toEqual({ time: "12:00" });
    expect(doc.agendaHeading).toBe(VECKOMOTE.agendaHeading);
    expect(doc.groups.map((g) => g.label)).toEqual(texts(blocks, "item"));
    expect(doc.groups.map((g) => g.key)).toEqual(doc.groups.map((_, i) => `ag-${i + 1}`));
    // The notes layout once, under the one catch-all item (Veckomöte's own "Övrigt"); its task copied into the tasks section.
    const other = doc.groups.find((g) => g.label === "Övrigt");
    expect(other?.lines.map((l) => l.kind)).toEqual(["fact", "decision", "task"]);
    expect(doc.groups.filter((g) => g !== other).every((g) => g.lines.length === 0)).toBe(true);
    expect(doc.tasks?.label).toBe(VECKOMOTE.tasksSection?.label);
    expect(doc.tasks?.lines).toHaveLength(1);
    expect(doc.tasks?.lines[0]).toMatchObject({ kind: "task", copyOf: other?.lines[2].id });
  });

  it("an info cell the meeting won't fill (Plats without a location) is left out, as the document leaves it out", () => {
    const profile = profileWith({ infoTable: ["Datum", "Tid", "Plats", "Närvarande"] });
    const bare = previewDocument({ profile, date: "2026-12-02" });
    expect(bare.info?.map((r) => r.label)).toEqual(["Datum", "Tid", "Närvarande"]);
    // The same rule as the meeting's document (buildDocument → infoRows).
    expect(bare.info).toEqual(infoRows(profile.infoTable));
    const located = previewDocument({ profile, date: "2026-12-02", info: { plats: "Klubbstugan" } });
    expect(located.info?.find((r) => r.label === "Plats")).toEqual({ label: "Plats", field: "text", value: "Klubbstugan" });
    expect(previewDocument({ profile, date: "2026-12-02", info: { plats: "  " } }).info?.some((r) => r.label === "Plats")).toBe(false);
  });

  it("without a planned time, Tid says it is written at the start", () => {
    const doc = previewDocument({ profile: VECKOMOTE, date: "2026-12-02" });
    expect(doc.preview).toEqual({ time: null });
  });

  it("§-numbered: the items' own words, as the meeting's outline stores them", () => {
    const doc = previewDocument({ profile: STYRELSEPROTOKOLL, date: "2026-12-02" });
    expect(doc.groups[0].label).toBe("Mötets öppnande");
  });

  it("a prepared agenda: its items in order, sub-points as the item's note", () => {
    const doc = previewDocument({ profile: VECKOMOTE, items: [{ label: "Julfika", sub: ["Lokal", "Budget"] }, { label: "Övrigt" }], date: "2026-12-03" });
    expect(doc.groups.map((g) => g.label)).toEqual(["Julfika", "Övrigt"]);
    expect(doc.groups[0].note).toBe("Lokal\nBudget");
  });

  it("an uploaded template: its fixed wording before and after, and its signature lines", () => {
    const profile = profileWith({ intro: ["Protokoll fört vid möte."], outro: ["Protokollet justeras vid nästa möte."], signatures: ["Ordförande", "Justerare"] });
    const doc = previewDocument({ profile, date: "2026-12-02" });
    expect(doc.fixed).toEqual({ before: ["Protokoll fört vid möte."], after: ["Protokollet justeras vid nästa möte."], signatures: ["Ordförande", "Justerare"] });
  });

  it("Tom: near-blank, one open item, no tasks section", () => {
    const doc = previewDocument({ profile: TOM, date: "2026-12-02" });
    expect(doc.groups.map((g) => g.label)).toEqual(["Övriga punkter"]);
    // No agenda heading (TOM.agendaHeading is null): the meeting's document writes none either (buildDocument).
    expect(doc.agendaHeading).toBeUndefined();
    expect(doc.tasks).toBeNull();
    expect(doc.fixed).toBeUndefined();
  });
});
