import { describe, expect, it } from "vitest";
import { SECTIONS } from "@/lib/docs/create";
import { formatItem } from "@/lib/docs/notes";
import { skeletonBlocks } from "@/lib/formats/skeleton";
import { ARSMOTE, ENKEL, STYRELSEPROTOKOLL, VECKOMOTE } from "@/lib/formats/standard";
import type { FormatProfile } from "@/lib/formats/schema";
import {
  DECISION_MARK,
  TASK_MARK,
  initialTemplate,
  parseTemplateParam,
  previewBlocks,
  startTemplates,
  templateParam,
  type PreviewBlock,
} from "./start-preview";

const texts = (blocks: PreviewBlock[], type: PreviewBlock["type"]) =>
  blocks.filter((b): b is Extract<PreviewBlock, { text: string }> => b.type === type && "text" in b).map((b) => b.text);

const ID_A = "00000000-0000-4000-8000-00000000000a";
const ID_B = "00000000-0000-4000-8000-00000000000b";

describe("previewBlocks: Standard (the v1 Doc)", () => {
  const blocks = previewBlocks({ profile: ENKEL, date: "2026-12-02" });

  it("has exactly the headings createMeetingDoc writes, in order", () => {
    expect(texts(blocks, "heading")).toEqual(SECTIONS.map((s) => s.title));
  });

  it("puts the notes writer's own marks on the decision and task placeholders", () => {
    // The marks formatItem writes in front of a decision and a task (what the Doc will show).
    const decision = formatItem({ section: "decision", text: "x" } as Parameters<typeof formatItem>[0]).split(" ")[0];
    const task = formatItem({ section: "action", text: "x" } as Parameters<typeof formatItem>[0]).split(" ")[0];
    expect(DECISION_MARK).toBe(decision);
    expect(TASK_MARK).toBe(task);
    const after = (title: string) => blocks[blocks.findIndex((b) => b.type === "heading" && b.text === title) + 1];
    expect(after("Beslut")).toMatchObject({ type: "placeholder", mark: DECISION_MARK });
    expect(after("Att göra")).toMatchObject({ type: "placeholder", mark: TASK_MARK });
    expect(after("Diskuterat")).toMatchObject({ type: "placeholder", mark: null });
  });

  it("never shows a format's agenda", () => {
    expect(blocks.some((b) => b.type === "item" || b.type === "title" || b.type === "field")).toBe(false);
  });
});

describe("previewBlocks: a format (the skeleton Doc)", () => {
  for (const profile of [VECKOMOTE, STYRELSEPROTOKOLL, ARSMOTE]) {
    it(`${profile.kind}: the same title, headings, items and lines as skeletonBlocks`, () => {
      const skeleton = skeletonBlocks(profile);
      const blocks = previewBlocks({ profile, date: "2026-12-02", time: "18:00" });
      const sk = (type: string) => skeleton.filter((b) => b.type === type).map((b) => ("text" in b ? b.text : ""));
      expect(texts(blocks, "title")).toEqual(sk("title"));
      expect(texts(blocks, "heading")).toEqual(sk("heading"));
      expect(texts(blocks, "item")).toEqual(sk("item"));
      expect(texts(blocks, "para")).toEqual(sk("para"));
      // The info table: its labels, Datum and Tid as the start fills them, the rest left empty.
      const fields = blocks.filter((b) => b.type === "field");
      expect(fields.map((f) => f.label)).toEqual(profile.infoTable);
      expect(fields.find((f) => f.label === "Datum")?.value).toBe("2026-12-02");
      expect(fields.find((f) => f.label === "Tid")?.value).toBe("18:00");
      expect(fields.find((f) => f.label === "Närvarande")?.value).toBe("");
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

  it("no time known: Tid stays empty", () => {
    const blocks = previewBlocks({ profile: VECKOMOTE, date: "2026-12-02" });
    expect(blocks.find((b) => b.type === "field" && b.label === "Tid")).toEqual({ type: "field", label: "Tid", value: "" });
  });
});

describe("startTemplates", () => {
  const learned: FormatProfile = { ...VECKOMOTE, kind: "learned", title: "Protokoll" };

  it("Enkel default: Standard only", () => {
    const list = startTemplates({ standardName: "Standard", def: { id: null, profile: ENKEL, name: "Enkel" } });
    expect(list.map((t) => t.key)).toEqual(["standard"]);
    expect(list[0].start).toEqual({ formatKind: "enkel" });
  });

  it("Standard, the förening's format, then a learned one; keys unique", () => {
    const list = startTemplates({
      standardName: "Standard",
      def: { id: ID_A, profile: VECKOMOTE, name: "Veckomöte" },
      learned: [
        { id: ID_B, profile: learned, name: "Ert format" },
        { id: ID_A, profile: VECKOMOTE, name: "dup" },
      ],
    });
    expect(list.map((t) => [t.key, t.name])).toEqual([
      ["standard", "Standard"],
      [`f-${ID_A}`, "Veckomöte"],
      [`f-${ID_B}`, "Ert format"],
    ]);
    expect(list[1].start).toEqual({ formatProfileId: ID_A });
  });

  it("a standard default without a row starts by kind", () => {
    const list = startTemplates({ standardName: "Standard", def: { id: null, profile: STYRELSEPROTOKOLL, name: "Styrelseprotokoll" } });
    expect(list[1]).toMatchObject({ key: "k-styrelseprotokoll", start: { formatKind: "styrelseprotokoll" } });
  });
});

describe("initialTemplate", () => {
  const list = startTemplates({
    standardName: "Standard",
    def: { id: ID_A, profile: VECKOMOTE, name: "Veckomöte" },
    learned: [{ id: ID_B, profile: { ...VECKOMOTE, kind: "learned" }, name: "Ert format" }],
  });

  it("the viewer's last meeting here decides", () => {
    expect(initialTemplate(list, { layout: "v1", format_profile_id: ID_A })).toBe("standard");
    expect(initialTemplate(list, { layout: "format", format_profile_id: ID_B })).toBe(`f-${ID_B}`);
  });

  it("no last meeting (or one in a format no longer offered): the förening's own format", () => {
    expect(initialTemplate(list, null)).toBe(`f-${ID_A}`);
    expect(initialTemplate(list, { layout: "format", format_profile_id: "00000000-0000-4000-8000-0000000000ff" })).toBe(`f-${ID_A}`);
  });

  it("only Standard: Standard", () => {
    expect(initialTemplate(list.slice(0, 1), null)).toBe("standard");
  });
});

describe("the ?mall= round trip", () => {
  it("parses what templateParam writes", () => {
    expect(parseTemplateParam(templateParam({ start: { formatKind: "enkel" } }))).toEqual({ formatKind: "enkel" });
    expect(parseTemplateParam(templateParam({ start: { formatProfileId: ID_A } }))).toEqual({ formatProfileId: ID_A });
  });

  it("refuses anything else", () => {
    for (const raw of [undefined, "", "k-learned", "k-x", "f-not-an-id", "standard", `f-${ID_A}x`]) expect(parseTemplateParam(raw)).toBeNull();
  });
});
