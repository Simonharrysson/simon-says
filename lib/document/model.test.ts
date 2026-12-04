import { describe, expect, it } from "vitest";
import type { NoteItemRow } from "@/lib/db/types";
import { DASH, expandCopies } from "@/lib/docs/format-render";
import { VECKOMOTE, ENKEL } from "@/lib/formats/standard";
import type { NotesItem } from "@/lib/notes/schema";
import { anchoredDoc, fmtMeeting, linesOf, renderInto } from "@/test/formatdoc";
import { agendaOrder, buildDocument, documentLines, infoRows, infoSlug } from "./model";

// The app's document has the Doc writer's structure: every line is the line planFormatRender
// writes (fictional data only).

const people = [
  { id: "p-anna", name: "Anna Berg", role: "Ordförande" },
  { id: "p-erik", name: "Erik Lund", role: null },
];
const outline = [
  { key: "ag-1", label: "Godkänn dagordning", role: "procedural" as const },
  { key: "ag-2", label: "Må-runda", role: "checkin" as unknown as "topic" }, // an old meeting's stored Må-runda (legacy)
  { key: "ag-3", label: "Från förra veckan", role: "followup" as const },
  { key: "ag-4", label: "Kommande event", role: "topic" as const },
  { key: "ag-5", label: "Ekonomi", role: "topic" as const },
  { key: "ag-6", label: "Övrigt", role: "other" as const },
];

const items: NotesItem[] = [
  { id: "n1", section: "note", text: "38 anmälda, 30 platser", anchor: "ag-4" },
  { id: "n2", section: "decision", text: "Hackathon 14 februari", anchor: "ag-4" },
  { id: "n3", section: "action", text: "Boka lokal", owner: "Anna Berg", due: "fredag", anchor: "ag-4" },
  { id: "n4", section: "note", text: "Väntelista öppnas", anchor: "ag-4" },
  { id: "n5", section: "decision", text: "Budget 8 000 kr", anchor: "ag-5" },
  { id: "n6", section: "action", text: "Skicka fakturan", owner: "Erik Lund", anchor: "ag-5" },
  { id: "n7", section: "note", text: "Lös kommentar om lokalen", anchor: "notes" },
];

function rendered() {
  const id = "11111111-1111-4111-8111-111111111111";
  const { doc, plan } = anchoredDoc(id);
  const meeting = fmtMeeting(id, plan);
  const ownerLabel = (o: string) => people.find((p) => p.name === o)?.role ?? o;
  const desired = expandCopies(items, [], VECKOMOTE);
  const r = renderInto(doc, meeting, [], desired, { ownerLabel });
  // An old meeting's stored Må-runda (legacy, lib/meetings/legacy-checkin): its role is in agenda_roles.
  const agenda_roles = { ...(meeting.agenda_roles ?? {}), "ag-2": "checkin" as unknown as "topic" };
  return { doc, meeting: { ...meeting, agenda_roles, agenda_outline: outline, title: "Styrelsemöte" }, rows: r.rows, lines: r.plan.lines! };
}

describe("buildDocument: the Doc writer's structure", () => {
  it("every line is exactly the line written into the Doc (without the '– ' placement prefix)", () => {
    const { meeting, rows, lines, doc } = rendered();
    const model = buildDocument({ meeting, rows, profile: VECKOMOTE, people });
    const shown = documentLines(model);
    expect(shown.length).toBe(rows.length);
    for (const line of shown) {
      const written = lines.get(line.id)!;
      expect(written.startsWith(DASH) ? written.slice(DASH.length) : written).toBe(line.docLine);
      // ...and it is in the Doc.
      expect(linesOf(doc)).toContain(written);
    }
  });

  it("agenda items in order (no Må-runda), facts → ✓ decisions → ☐ tasks under each, then notes, then the tasks section", () => {
    const { meeting, rows } = rendered();
    const model = buildDocument({ meeting, rows, profile: VECKOMOTE, people });
    expect(model.groups.map((g) => g.label)).toEqual(["Godkänn dagordning", "Från förra veckan", "Kommande event", "Ekonomi", "Övrigt", "Anteckningar"]);
    const event = model.groups.find((g) => g.key === "ag-4")!;
    expect(event.lines.map((l) => [l.kind, l.text])).toEqual([
      ["fact", "38 anmälda, 30 platser"],
      ["fact", "Väntelista öppnas"],
      ["decision", "Hackathon 14 februari"],
      ["task", "Boka lokal"],
    ]);
    expect(event.lines[3]).toMatchObject({ owner: "Anna Berg", due: "fredag", done: false, edited: false });
    // The Doc labels by role (veckomöte groups by role); the app names the person.
    expect(event.lines[3].docLine).toBe("☐ Ordförande: Boka lokal (fredag).");
    expect(model.tasks?.label).toBe("Vad ska vi göra till nästa gång?");
    expect(model.tasks?.lines.map((l) => [l.id, l.copyOf])).toEqual([
      ["n3-t", "n3"],
      ["n6-t", "n6"],
    ]);
    expect(model.empty).toBe(false);
  });

  it("never shows a deleted line, the now line, an info cell or a Må-runda line; attendees go to the header", () => {
    const { meeting, rows } = rendered();
    const extra: NoteItemRow[] = [
      { ...rows[0], id: "x1", section: "now", anchor: null, text: "Ekonomi" },
      { ...rows[0], id: "x2", section: "note", anchor: "ag-2", text: "Alla mår bra" },
      { ...rows[0], id: "x3", section: "note", anchor: "info.tid", text: "18:05–19:10" },
      { ...rows[0], id: "x4", deleted_by_human: true },
      { ...rows[0], id: "info-narvarande", section: "attendees", anchor: "info.narvarande", text: "Anna Berg, Erik Lund" },
    ];
    const model = buildDocument({ meeting, rows: [...rows, ...extra], profile: VECKOMOTE, people });
    const ids = documentLines(model).map((l) => l.id);
    for (const id of ["x1", "x2", "x3", "x4", "info-narvarande"]) expect(ids).not.toContain(id);
    expect(model.attendees).toEqual(["Anna Berg, Erik Lund"]);
  });

  it("a line a person edited in the Doc shows its paragraph's words without doubled marks, no owner fields", () => {
    const { meeting, rows } = rendered();
    const edited = rows.map((r) => (r.id === "n3" ? { ...r, locked: true, text: "☐ Ordförande: Boka lokalen i Kårallen", owner: null, due: null } : r));
    const line = documentLines(buildDocument({ meeting, rows: edited, profile: VECKOMOTE, people })).find((l) => l.id === "n3")!;
    expect(line).toMatchObject({ text: "Ordförande: Boka lokalen i Kårallen", owner: null, due: null, edited: true });
  });

  it("an app-edited line keeps its owner and due (the row is the truth)", () => {
    const { meeting, rows } = rendered();
    const edited = rows.map((r) => (r.id === "n6" ? { ...r, locked: true, edited_at: "2026-11-25T17:30:00Z", due: "5 dec", due_date: "2026-12-05" } : r));
    const line = documentLines(buildDocument({ meeting, rows: edited, profile: VECKOMOTE, people })).find((l) => l.id === "n6")!;
    expect(line).toMatchObject({ owner: "Erik Lund", ownerPersonId: "p-erik", due: "5 dec", dueDate: "2026-12-05", edited: true });
    expect(line.docLine).toBe("☐ Erik Lund: Skicka fakturan (5 dec).");
  });

  it("a meeting without anchors (v1, no Doc): one notes group and the tasks", () => {
    const base = { meeting_id: "m", owner: null, due: null, locked: false, deleted_by_human: false, last_rendered_text: null, range_name: null };
    const rows: NoteItemRow[] = [
      { ...base, id: "n1", section: "decision", text: "Ny logga", position: 0 },
      { ...base, id: "n2", section: "action", text: "Beställ tröjor", owner: "Erik Lund", position: 0 },
      { ...base, id: "n3", section: "note", text: "Tre förslag på logga", position: 0 },
    ];
    const model = buildDocument({ meeting: { id: "m", started_at: "2026-11-25T17:05:00Z" }, rows, profile: ENKEL, people });
    expect(model.groups.map((g) => [g.key, g.lines.map((l) => l.id)])).toEqual([["notes", ["n3", "n1"]]]);
    expect(model.tasks?.lines.map((l) => l.text)).toEqual(["Beställ tröjor"]);
  });

  it("a topic-led meeting (Standard, Privat; with or without a Doc): Att göra only once there is a task", () => {
    const base = { meeting_id: "m", owner: null, due: null, locked: false, deleted_by_human: false, last_rendered_text: null, range_name: null };
    const fact: NoteItemRow = { ...base, id: "n1", section: "note", text: "Kapitel 4 handlar om grafer", anchor: "ag-1", position: 0 };
    const task: NoteItemRow = { ...base, id: "n2", section: "action", text: "Läsa kapitel 5", owner: "Alva Lind", anchor: "ag-1", position: 1 };
    const copy: NoteItemRow = { ...task, id: "n2-t", anchor: "tasks", copy_of: "n2", position: 0 };
    const outline = [{ key: "ag-1", label: "Grafer", role: "topic" as const }];
    const m = { id: "m", started_at: "2026-12-04T09:00:00Z", layout: "v1" as const, agenda_outline: outline };
    const app = { ...m, section_ranges: { app_topics: true } };
    const topicDoc = { ...m, doc_id: "doc1", section_ranges: { tasks: "ss-m-sec-tasks" } };
    for (const meeting of [app, topicDoc]) {
      const none = buildDocument({ meeting, rows: [fact], profile: ENKEL, people });
      expect(none.groups.map((g) => g.label)).toEqual(["Grafer"]);
      expect(none.tasks).toBeNull();
      const some = buildDocument({ meeting, rows: [fact, task, copy], profile: ENKEL, people });
      expect(some.tasks?.label).toBe(ENKEL.tasksSection?.label);
      expect(some.tasks?.lines.map((l) => l.id)).toEqual(["n2-t"]);
    }
    // An old Privat recording (flat, no flag) and a template's format keep their tasks section, even empty.
    expect(buildDocument({ meeting: { id: "m", started_at: m.started_at, section_ranges: {} }, rows: [fact], profile: ENKEL, people }).tasks).not.toBeNull();
    expect(buildDocument({ meeting: { ...m, layout: "format" }, rows: [fact], profile: VECKOMOTE, people }).tasks).not.toBeNull();
  });

  it("agendaOrder: the outline first, then other anchors by number; a missing label stays null (never dropped)", () => {
    const order = agendaOrder(
      { id: "m", started_at: "2026-11-25T17:05:00Z", agenda_outline: [{ key: "ag-2", label: "Ekonomi", role: "topic" }], agenda_labels: { "ag-10": "Fest" } },
      [{ anchor: "ag-3" } as NoteItemRow, { anchor: "ag-10" } as NoteItemRow],
    );
    expect(order.map((o) => [o.key, o.label])).toEqual([
      ["ag-2", "Ekonomi"],
      ["ag-3", null],
      ["ag-10", "Fest"],
    ]);
  });

  it("an empty meeting is empty but keeps its agenda", () => {
    const model = buildDocument({ meeting: { id: "m", started_at: "2026-11-25T17:05:00Z", agenda_outline: outline }, rows: [], profile: VECKOMOTE });
    expect(model.empty).toBe(true);
    expect(model.groups.length).toBe(5);
  });

  it("a format's info table and agenda heading are in the document, filled from the meeting; a cell with nothing is left out", () => {
    const profile = { ...VECKOMOTE, infoTable: ["Datum", "Tid", "Plats", "Närvarande"], agendaHeading: "Dagordning" };
    const base = { meeting_id: "m", owner: null, due: null, locked: false, deleted_by_human: false, last_rendered_text: null, range_name: null };
    const rows: NoteItemRow[] = [
      { ...base, id: "a1", section: "attendees", text: "Närvarande: Anna, Erik", position: 0 },
      { ...base, id: "i1", section: "note", text: "Klubbstugan", anchor: "info.plats", position: 0 },
    ];
    const model = buildDocument({ meeting: { id: "m", started_at: "2026-11-25T17:05:00Z", agenda_outline: outline }, rows, profile });
    expect(model.agendaHeading).toBe("Dagordning");
    expect(model.info).toEqual([
      { label: "Datum", field: "date" },
      { label: "Tid", field: "time" },
      { label: "Plats", field: "text", value: "Klubbstugan" },
      { label: "Närvarande", field: "attendees" },
    ]);
    expect(model.attendees).toEqual(["Anna, Erik"]);
    // The info cell is never a line.
    expect(documentLines(model).some((l) => l.id === "i1")).toBe(false);
    // Plats not known: left out quietly (Datum, Tid and Närvarande stay: the meeting fills them).
    const unknown = buildDocument({ meeting: { id: "m", started_at: "2026-11-25T17:05:00Z", agenda_outline: outline }, rows: [], profile });
    expect(unknown.info?.map((r) => r.label)).toEqual(["Datum", "Tid", "Närvarande"]);
  });

  it("a format without an info table or agenda heading shows neither", () => {
    const model = buildDocument({ meeting: { id: "m", started_at: "2026-11-25T17:05:00Z" }, rows: [], profile: ENKEL });
    expect(model.info).toBeUndefined();
    expect(model.agendaHeading).toBeUndefined();
    expect(infoRows(null)).toBeUndefined();
    expect(infoSlug("Närvarande")).toBe("narvarande");
  });
});
