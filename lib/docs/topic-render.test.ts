import { describe, expect, it, vi } from "vitest";
import type { docs_v1 } from "@googleapis/docs";
import type { MeetingRow, NoteItemRow } from "@/lib/db/types";
import { ENKEL } from "@/lib/formats/standard";
import type { NotesItem } from "@/lib/notes/schema";
import { groupByTopic, type Topic } from "@/lib/notes/topics";
import { knownTopics, topicDesired, topicRangesAfterRender } from "@/lib/meetings/topic-tick";
import { applyOps } from "@/lib/notes/engine";
import { TAB, docOf, paraEl } from "@/test/docsim";
import { applyDoc, linesOf } from "@/test/formatdoc";
import { diffHumanEdits, currentItems, renderedRows } from "./notes";
import { parseNotesTab } from "./tab";
import { TOPIC_ATTENDEES_ROW, attendeesItem, planTopicRender, topicLine, topicsFromDoc, virtualRows } from "./topic-render";

type Doc = docs_v1.Schema$Document;
const M = "m1";
const HEADER = `ss-${M}-header`;
const TASKS = `ss-${M}-sec-tasks`;

/**
 * A new topic Doc as createMeetingDoc({ topics: true }) writes it: the header line only ("Att göra"
 * comes with the first task; its range name is reserved in section_ranges).
 */
function topicDoc(): { doc: Doc; meeting: MeetingRow } {
  const doc = docOf([paraEl("LIVE · uppdaterad –")]);
  applyDoc(doc, [{ createNamedRange: { name: HEADER, range: { tabId: TAB, startIndex: 1, endIndex: 20 } } }]);
  const meeting = {
    id: M,
    org_id: "o",
    notes_tab_id: TAB,
    header_range: HEADER,
    header_rendered: "LIVE · uppdaterad –",
    section_ranges: { tasks: TASKS },
    layout: "v1",
    started_at: "2026-12-03T17:05:00Z",
  } as unknown as MeetingRow;
  return { doc, meeting };
}

/** One tick's render, as runTick does it for a topic Doc. */
function tick(doc: Doc, meeting: MeetingRow, rows: NoteItemRow[], items: NotesItem[], engineTopics: Topic[] = [], header?: string) {
  const tab = parseNotesTab(doc, TAB);
  const diff = diffHumanEdits(rows, currentItems(tab, rows));
  const topics = knownTopics(topicsFromDoc(tab, meeting.section_ranges ?? {}, diff.rows), engineTopics);
  const desired = topicDesired(items, diff);
  const plan = planTopicRender(meeting, tab, diff.rows, desired, { profile: ENKEL, ownerLabel: (o) => o, headerText: header, topics });
  applyDoc(doc, plan.requests);
  // As runTick: the headings written and every live heading's last label.
  meeting.section_ranges = topicRangesAfterRender(meeting.section_ranges, plan.newTopics, topics) ?? meeting.section_ranges;
  return { rows: virtualRows(renderedRows(M, diff.rows, desired, plan), diff.rows), plan };
}

const style = (doc: Doc, text: string) =>
  doc.tabs![0].documentTab!.body!.content!.find((el) => el.paragraph?.elements?.[0]?.textRun?.content === `${text}\n`)?.paragraph?.paragraphStyle?.namedStyleType;

const lokalen: Topic = { key: "ag-1", label: "Lokalen" };
const fest: Topic = { key: "ag-2", label: "Sommarfesten" };

describe("planTopicRender: a topic Doc as the meeting goes", () => {
  it("first tick: the Närvarande line, a topic heading with its lines in order, the task collected in Att göra", () => {
    const { doc, meeting } = topicDoc();
    const items: NotesItem[] = [
      { id: "n1", section: "attendees", text: "Karin Ek" },
      { id: "n2", section: "attendees", text: "Samir Haddad" },
      { id: "n3", section: "now", text: "Lokalen och hyran" },
      { id: "n4", section: "action", text: "Skicka avtalet", owner: "Karin Ek", due: "fredag", anchor: "ag-1" },
      { id: "n5", section: "decision", text: "Vi hyr lokalen från mars", anchor: "ag-1" },
      { id: "n6", section: "note", text: "Hyran 4 000 kr i månaden", anchor: "ag-1" },
    ];
    const { rows, plan } = tick(doc, meeting, [], items, [lokalen], "2026-12-03 · LIVE · uppdaterad 18:05");
    expect(linesOf(doc)).toEqual([
      "2026-12-03 · LIVE · uppdaterad 18:05",
      "Närvarande: Karin Ek, Samir Haddad",
      "Lokalen",
      "– Hyran 4 000 kr i månaden.",
      "✓ Vi hyr lokalen från mars.",
      "☐ Karin Ek: Skicka avtalet (fredag).",
      "Att göra",
      "☐ Karin Ek: Skicka avtalet (fredag).",
    ]);
    expect(style(doc, "Lokalen")).toBe("HEADING_3");
    expect(style(doc, "– Hyran 4 000 kr i månaden.")).toBe("NORMAL_TEXT");
    expect(plan.newTopics).toEqual([{ key: "ag-1", name: `ss-${M}-ag-1` }]);
    // "now" and the attendee items stay on the rows only (no range, no line); the copy is a row too.
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const id of ["n1", "n2", "n3"]) expect(byId.get(id)).toMatchObject({ range_name: null, last_rendered_text: null });
    expect(byId.get("n4-t")).toMatchObject({ anchor: "tasks", copy_of: "n4" });
    expect(byId.get("n6")).toMatchObject({ anchor: "ag-1", last_rendered_text: "– Hyran 4 000 kr i månaden." });
    expect(byId.get(TOPIC_ATTENDEES_ROW)).toMatchObject({ anchor: "info.narvarande", section: "note" });
    // The heading is in the Doc now: the next tick reads the topic from there.
    expect(topicsFromDoc(parseNotesTab(doc, TAB), meeting.section_ranges ?? {})).toEqual([lokalen]);
  });

  it("later ticks: a fact goes before the topic's decisions, a new topic comes after the last one and before Att göra", () => {
    const { doc, meeting } = topicDoc();
    const t1: NotesItem[] = [
      { id: "n1", section: "note", text: "Hyran 4 000 kr i månaden", anchor: "ag-1" },
      { id: "n2", section: "decision", text: "Vi hyr lokalen från mars", anchor: "ag-1" },
    ];
    let { rows } = tick(doc, meeting, [], t1, [lokalen]);
    const t2: NotesItem[] = [
      ...t1,
      { id: "n3", section: "note", text: "Nyckel hämtas hos vaktmästaren", anchor: "ag-1" },
      { id: "n4", section: "note", text: "Fest 14 juni i parken", anchor: "ag-2" },
      { id: "n5", section: "action", text: "Boka parken", owner: "Samir Haddad", anchor: "ag-2" },
    ];
    ({ rows } = tick(doc, meeting, rows, t2, [lokalen, fest]));
    expect(linesOf(doc)).toEqual([
      "LIVE · uppdaterad –",
      "Lokalen",
      "– Hyran 4 000 kr i månaden.",
      "– Nyckel hämtas hos vaktmästaren.",
      "✓ Vi hyr lokalen från mars.",
      "Sommarfesten",
      "– Fest 14 juni i parken.",
      "☐ Samir Haddad: Boka parken.",
      "Att göra",
      "☐ Samir Haddad: Boka parken.",
    ]);
    // Renders the same lines again: nothing to do.
    const again = tick(doc, meeting, rows, t2, [lokalen, fest]);
    expect(again.plan.requests).toEqual([]);
  });

  it("a person's own line under a topic stays; ours go after it; their edit locks our line", () => {
    const { doc, meeting } = topicDoc();
    const t1: NotesItem[] = [{ id: "n1", section: "note", text: "Hyran 4 000 kr i månaden", anchor: "ag-1" }];
    let { rows } = tick(doc, meeting, [], t1, [lokalen]);
    const fact = parseNotesTab(doc, TAB).paragraphs.find((p) => p.text.startsWith("– Hyran"))!;
    applyDoc(doc, [{ insertText: { text: "\nEgen rad av Karin", location: { tabId: TAB, index: fact.end - 1 } } }]);
    ({ rows } = tick(doc, meeting, rows, [...t1, { id: "n2", section: "decision", text: "Vi hyr", anchor: "ag-1" }], [lokalen]));
    expect(linesOf(doc).slice(1, 5)).toEqual(["Lokalen", "– Hyran 4 000 kr i månaden.", "Egen rad av Karin", "✓ Vi hyr."]);
    // Karin rewrites our fact: it locks, and a later change from the engine never touches it.
    const ours = parseNotesTab(doc, TAB).paragraphs.find((p) => p.text.startsWith("– Hyran"))!;
    applyDoc(doc, [{ insertText: { text: " (inkl. el)", location: { tabId: TAB, index: ours.end - 2 } } }]);
    const r = tick(doc, meeting, rows, [{ ...t1[0], text: "Hyran 5 000 kr" }, { id: "n2", section: "decision", text: "Vi hyr", anchor: "ag-1" }], [lokalen]);
    expect(linesOf(doc)[2]).toBe("– Hyran 4 000 kr i månaden (inkl. el).");
    expect(r.rows.find((x) => x.id === "n1")?.locked).toBe(true);
  });

  it("a topic left without any line loses its heading; a person's line keeps it", () => {
    const { doc, meeting } = topicDoc();
    const t1: NotesItem[] = [
      { id: "n1", section: "note", text: "Hyran 4 000 kr", anchor: "ag-1" },
      { id: "n2", section: "note", text: "Fest 14 juni", anchor: "ag-2" },
    ];
    const { rows } = tick(doc, meeting, [], t1, [lokalen, fest]);
    tick(doc, meeting, rows, [t1[0]], [lokalen, fest]);
    expect(linesOf(doc)).toEqual(["LIVE · uppdaterad –", "Lokalen", "– Hyran 4 000 kr."]);
    expect(topicsFromDoc(parseNotesTab(doc, TAB), meeting.section_ranges ?? {})).toEqual([lokalen, { key: "ag-2", label: "Sommarfesten", gone: true }]);
    // A person wrote under a topic: when our last line there goes, the heading stays with their line.
    const b = topicDoc();
    const r1 = tick(b.doc, b.meeting, [], t1, [lokalen, fest]);
    const ours = parseNotesTab(b.doc, TAB).paragraphs.find((p) => p.text.startsWith("– Fest"))!;
    applyDoc(b.doc, [{ insertText: { text: "\nTa med filtar", location: { tabId: TAB, index: ours.end - 1 } } }]);
    tick(b.doc, b.meeting, r1.rows, [t1[0]], [lokalen, fest]);
    expect(linesOf(b.doc).slice(3, 5)).toEqual(["Sommarfesten", "Ta med filtar"]);
  });

  it("a removed task takes its Att göra copy with it, and the empty Att göra heading too; the next task writes it again", () => {
    const { doc, meeting } = topicDoc();
    const task: NotesItem = { id: "n1", section: "action", text: "Boka parken", owner: "Bo", anchor: "ag-1" };
    const fact: NotesItem = { id: "n2", section: "note", text: "Fest 14 juni", anchor: "ag-1" };
    const { rows } = tick(doc, meeting, [], [fact, task], [lokalen]);
    expect(linesOf(doc)).toEqual(["LIVE · uppdaterad –", "Lokalen", "– Fest 14 juni.", "☐ Bo: Boka parken.", "Att göra", "☐ Bo: Boka parken."]);
    const r2 = tick(doc, meeting, rows, [fact], [lokalen]);
    // No empty fixed section (review 2026-12-03): with its last task, "Att göra" goes too.
    expect(linesOf(doc)).toEqual(["LIVE · uppdaterad –", "Lokalen", "– Fest 14 juni."]);
    expect(style(doc, "– Fest 14 juni.")).not.toBe("HEADING_3");
    expect(meeting.section_ranges).toMatchObject({ tasks: TASKS });
    // A later task: "Att göra" is written again, a heading, after the topics.
    const again: NotesItem = { id: "n3", section: "action", text: "Köpa ved", owner: "Bo", anchor: "ag-1" };
    tick(doc, meeting, r2.rows, [fact, again], [lokalen]);
    expect(linesOf(doc)).toEqual(["LIVE · uppdaterad –", "Lokalen", "– Fest 14 juni.", "☐ Bo: Köpa ved.", "Att göra", "☐ Bo: Köpa ved."]);
    expect(style(doc, "Att göra")).toBe("HEADING_3");
  });

  it("no task, no Att göra: a meeting without tasks never shows the heading", () => {
    const { doc, meeting } = topicDoc();
    tick(doc, meeting, [], [{ id: "n1", section: "note", text: "Hyran 4 000 kr", anchor: "ag-1" }], [lokalen]);
    expect(linesOf(doc)).toEqual(["LIVE · uppdaterad –", "Lokalen", "– Hyran 4 000 kr."]);
  });
});

describe("topic lines and the model's groups agree", () => {
  it("the Doc's order under a topic is groupByTopic's: facts, decisions, tasks; Att göra holds every task", () => {
    const items: NotesItem[] = [
      { id: "n1", section: "action", text: "Boka", owner: "Bo", anchor: "ag-1" },
      { id: "n2", section: "decision", text: "Ja", anchor: "ag-1" },
      { id: "n3", section: "note", text: "Fakta", anchor: "ag-1" },
    ];
    const { doc, meeting } = topicDoc();
    tick(doc, meeting, [], items, [lokalen]);
    const { groups, tasks } = groupByTopic([lokalen], items);
    const ctx = { profile: ENKEL, ownerLabel: (o: string) => o };
    const g = groups[0];
    expect(linesOf(doc).slice(1, 5)).toEqual([g.topic.label, ...[...g.facts, ...g.decisions, ...g.tasks].map((i) => topicLine(i, ctx))]);
    expect(linesOf(doc).slice(6)).toEqual(tasks.map((i) => topicLine({ ...i, anchor: "tasks" }, ctx)));
  });

  it("attendeesItem: names once, in order; nobody named yet: no line", () => {
    expect(attendeesItem([{ section: "attendees", text: "Anna" }, { section: "attendees", text: "anna" }, { section: "attendees", text: "Bo" }])?.text).toBe("Anna, Bo");
    expect(attendeesItem([{ section: "note", text: "x" }])).toBeNull();
  });
});

describe("saveTopicOutline", () => {
  const rows = [{ id: "n1", section: "note", text: "x", anchor: "ag-1", deleted_by_human: false }] as NoteItemRow[];
  it("writes the outline once it changed, never when it did not", async () => {
    const { saveTopicOutline } = await import("@/lib/meetings/topic-tick");
    const meeting: { id: string; agenda_outline?: unknown } = { id: "m" };
    const writes: unknown[] = [];
    const write = async (o: unknown) => (writes.push(o), { error: null });
    await saveTopicOutline(meeting, [lokalen, fest], rows, write);
    await saveTopicOutline(meeting, [lokalen, fest], rows, write);
    expect(writes).toEqual([[{ key: "ag-1", label: "Lokalen", role: "topic" }]]);
  });
});

describe("planTopicDocRender (an app edit, PR #114) and renderItems' guard", () => {
  it("edits one line in place; every other line handed over locked stays, headings included", async () => {
    const { planTopicDocRender } = await import("./topic-render");
    const { doc, meeting } = topicDoc();
    const items: NotesItem[] = [
      { id: "n1", section: "note", text: "Hyran 4 000 kr", anchor: "ag-1" },
      { id: "n2", section: "action", text: "Boka parken", owner: "Bo", anchor: "ag-2" },
    ];
    const { rows } = tick(doc, meeting, [], items, [lokalen, fest]);
    const locked = rows.map((r) => (r.id === "n1" ? r : { ...r, locked: true }));
    const plan = planTopicDocRender(meeting, parseNotesTab(doc, TAB), locked, [{ ...items[0], text: "Hyran 5 000 kr" }]);
    applyDoc(doc, plan.requests);
    expect(linesOf(doc)).toEqual(["LIVE · uppdaterad –", "Lokalen", "– Hyran 5 000 kr.", "Sommarfesten", "☐ Bo: Boka parken.", "Att göra", "☐ Bo: Boka parken."]);
  });

  it("renderItems never writes a topic Doc without its planner", async () => {
    const { renderItems } = await import("./notes");
    const { meeting } = topicDoc();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await renderItems({} as never, meeting, [], [], "REV_1");
    expect(res).toEqual({ status: "skipped", reason: "format-planner-missing" });
  });
});

// Review 2026-12-03: a heading a person deleted must not come back when Claude names it again. The
// label only lived in the Doc, so a deleted heading came back from topicsFromDoc as label "" and
// findTopic could not know "Borta" was it: a new "Borta" heading was written.
describe("a heading a person deleted never comes back (through topicsFromDoc and the engine)", () => {
  it("Claude naming the deleted heading again puts the line under the current topic", () => {
    const { doc, meeting } = topicDoc();
    const engine = (rows: NoteItemRow[], items: NotesItem[], ops: Parameters<typeof applyOps>[1]) => {
      const topics = topicsFromDoc(parseNotesTab(doc, TAB), meeting.section_ranges ?? {}, rows);
      const r = applyOps(items, ops, { topics, nextId: `n${items.length + 1}` });
      return { items: r.items, topics: r.topics! };
    };
    const t1 = engine([], [], [
      { op: "add", item: { id: "x1", section: "note", text: "Två slutar i maj" }, topic: "Borta" },
      { op: "add", item: { id: "x2", section: "note", text: "Hyran 4 000 kr" }, topic: "Lokalen" },
    ]);
    const r1 = tick(doc, meeting, [], t1.items, t1.topics);
    expect(linesOf(doc)).toEqual(["LIVE · uppdaterad –", "Borta", "– Två slutar i maj.", "Lokalen", "– Hyran 4 000 kr."]);
    expect(meeting.section_ranges).toMatchObject({ topic_labels: { "ag-1": "Borta", "ag-2": "Lokalen" } });

    // A person deletes the "Borta" heading (its line stays).
    const heading = parseNotesTab(doc, TAB).paragraphs.find((p) => p.text === "Borta\n")!;
    applyDoc(doc, [{ deleteContentRange: { range: { tabId: TAB, startIndex: heading.start, endIndex: heading.end } } }]);
    expect(topicsFromDoc(parseNotesTab(doc, TAB), meeting.section_ranges ?? {}, r1.rows)).toEqual([
      { key: "ag-1", label: "Borta", gone: true },
      { key: "ag-2", label: "Lokalen" },
    ]);

    // Claude names it again, by label and by key: both go under the current topic, no new heading.
    const t2 = engine(r1.rows, t1.items, [
      { op: "add", item: { id: "x3", section: "note", text: "Tunt på helgerna" }, topic: "Borta" },
      { op: "add", item: { id: "x4", section: "decision", text: "Fråga två extra" }, topic: "ag-1" },
    ]);
    expect(t2.topics.map((t) => t.key)).toEqual(["ag-1", "ag-2"]);
    tick(doc, meeting, r1.rows, t2.items, t2.topics);
    expect(linesOf(doc).filter((l) => l === "Borta")).toEqual([]);
    expect(linesOf(doc)).toEqual(["LIVE · uppdaterad –", "– Två slutar i maj.", "Lokalen", "– Hyran 4 000 kr.", "– Tunt på helgerna.", "✓ Fråga två extra."]);
  });
});
