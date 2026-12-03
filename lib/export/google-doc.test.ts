import { describe, expect, it } from "vitest";
import { buildDocument } from "@/lib/document/model";
import type { NoteItemRow } from "@/lib/db/types";
import { TOM, VECKOMOTE } from "@/lib/formats/standard";
import { TAB, apply, docOf, paraEl } from "@/test/docsim";
import { protocolParagraphs, protocolRequests } from "./google-doc";

// The one Google Docs export (0094): the app's document, as paragraphs and Docs requests. Fictional rows only.

const row = (r: Partial<NoteItemRow> & Pick<NoteItemRow, "id" | "section" | "text">): NoteItemRow => ({
  meeting_id: "m1",
  owner: null,
  due: null,
  locked: false,
  deleted_by_human: false,
  last_rendered_text: null,
  range_name: null,
  position: 0,
  ...r,
});

const meeting = {
  id: "m1",
  started_at: "2026-12-03T17:05:00Z",
  ended_at: "2026-12-03T18:30:00Z",
  title: "Vårfesten och lokalen",
  layout: "format" as const,
  agenda_outline: [
    { key: "ag-1", label: "Godkänn dagordning", role: "procedural" as const },
    { key: "ag-2", label: "Vårfesten", role: "topic" as const },
  ],
  agenda_roles: { "ag-1": "procedural" as const, "ag-2": "topic" as const },
};

describe("protocolParagraphs", () => {
  it("title, org and time, who was there, each item with its lines as the Doc writer renders them, the tasks section, the footer", () => {
    const doc = buildDocument({
      meeting,
      profile: VECKOMOTE,
      rows: [
        row({ id: "a1", section: "attendees", text: "Närvarande: Anna Berg, Olle Ek" }),
        row({ id: "n1", section: "note", text: "38 anmälda, 30 platser.", anchor: "ag-2", kind: "note" }),
        row({ id: "d1", section: "decision", text: "Festen hålls 14 maj.", anchor: "ag-2", kind: "decision" }),
        row({ id: "t1", section: "action", text: "Boka lokalen", owner: "Anna Berg", anchor: "ag-2", kind: "task" }),
        row({ id: "t1-t", section: "action", text: "Boka lokalen", owner: "Anna Berg", anchor: "tasks", kind: "task", copy_of: "t1", position: 1 }),
      ],
    });
    const paras = protocolParagraphs(doc, { name: "Kafé Lärkan" });
    expect(paras[0]).toEqual({ text: "Vårfesten och lokalen", style: "TITLE" });
    expect(paras[1].text).toBe("Kafé Lärkan · 2026-12-03, 18.05–19.30");
    expect(paras[2].text).toBe("Närvarande: Anna Berg, Olle Ek");
    const texts = paras.map((p) => p.text);
    expect(texts).toContain("Godkänn dagordning");
    expect(paras.find((p) => p.text === "Vårfesten")?.style).toBe("HEADING_2");
    expect(texts.some((t) => t.includes("38 anmälda, 30 platser."))).toBe(true);
    expect(texts.some((t) => t.startsWith("✓") || t.includes("Festen hålls 14 maj."))).toBe(true);
    expect(paras.find((p) => p.text === VECKOMOTE.tasksSection!.label)?.style).toBe("HEADING_2");
    expect(texts.filter((t) => t.includes("Boka lokalen"))).toHaveLength(2);
    expect(texts.at(-1)).toBe("Skapat i Simon Says");
  });

  it("never a line break inside a paragraph; a meeting without a title is named by its date", () => {
    const doc = buildDocument({
      meeting: { ...meeting, title: null, agenda_outline: [], agenda_roles: {}, layout: "v1" },
      profile: TOM,
      rows: [row({ id: "n1", section: "note", text: "Rad ett\nrad två" })],
    });
    const paras = protocolParagraphs(doc, { name: "Kafé\nLärkan" });
    expect(paras[0].text).toBe("Möte 2026-12-03");
    for (const p of paras) expect(p.text).not.toMatch(/\n/);
  });
});

describe("protocolRequests", () => {
  it("one insert at the start and a style per heading, at the right indexes (written into a Doc)", () => {
    const paras = [
      { text: "Möte", style: "TITLE" as const },
      { text: "Kafé Lärkan · 2026-12-03", style: "NORMAL_TEXT" as const },
      { text: "Vårfesten", style: "HEADING_2" as const },
      { text: "– 38 anmälda", style: "NORMAL_TEXT" as const },
    ];
    const reqs = protocolRequests(TAB, paras);
    expect(reqs).toHaveLength(3);
    const doc = apply(docOf([paraEl("")]), reqs);
    const paragraphs = doc.tabs![0].documentTab!.body!.content!
      .filter((e) => e.paragraph)
      .map((e) => ({
        text: (e.paragraph!.elements ?? []).map((x) => x.textRun?.content ?? "").join("").replace(/\n$/, ""),
        style: e.paragraph!.paragraphStyle?.namedStyleType,
      }));
    expect(paragraphs.slice(0, 4)).toEqual([
      { text: "Möte", style: "TITLE" },
      { text: "Kafé Lärkan · 2026-12-03", style: "NORMAL_TEXT" },
      { text: "Vårfesten", style: "HEADING_2" },
      { text: "– 38 anmälda", style: "NORMAL_TEXT" },
    ]);
  });

  it("nothing to write: no requests", () => {
    expect(protocolRequests(TAB, [])).toEqual([]);
  });
});
