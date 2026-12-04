import type { DocGroup, MeetingDocument } from "@/lib/document/model";

// The document's agenda items (or topics) as the downloads write them: the same headings, the
// prepared note under its heading (0096) and the lines as the document renders them ("– fact",
// "✓ decision", "☐ task"). The source is lib/document/model.ts buildDocument, the one the meeting
// page and the share link show, so Word, PDF and Google Docs say what they say. Pure.

export interface ExportSection {
  heading: string;
  /** The preparer's note under the heading, line by line. */
  note: string[];
  lines: string[];
}

/** A group's heading as written: its label, else the document's own fallback (Swedish, as the record). */
export function groupLabel(g: DocGroup, n: number): string {
  if (g.label) return g.label;
  if (g.key === "tasks") return "Att göra";
  if (g.key === "notes") return "Anteckningar";
  return `Punkt ${n}`;
}

/** Every heading of the document but the tasks section (the downloads list tasks with their fields). */
export function documentSections(doc: MeetingDocument): ExportSection[] {
  let n = 0;
  return doc.groups.map((g) => {
    if (g.key.startsWith("ag-")) n++;
    return {
      heading: groupLabel(g, n),
      note: (g.note ?? "")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean),
      lines: g.lines.map((l) => (l.docLine || l.text).trim()).filter(Boolean),
    };
  });
}
