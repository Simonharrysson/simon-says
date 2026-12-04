import "server-only";
import { AlignmentType, Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import { LABELS, type ExportMeeting } from "./model";

// The meeting as a Word document (.docx, the `docx` library: plain OOXML, no macros, nothing
// fetched). Headings Word's navigation pane understands; every text a run, so Swedish characters
// and any other Unicode go through as they are.

const meta = (text: string) => new TextRun({ text, color: "666666", size: 20 });

function taskParagraphs(t: ExportMeeting["tasks"][number]): Paragraph[] {
  const lines: Paragraph[] = [
    new Paragraph({
      bullet: { level: 0 },
      spacing: { before: 120 },
      children: [new TextRun({ text: t.text, bold: true }), ...(t.done ? [meta(`  (${LABELS.done})`)] : [])],
    }),
  ];
  const fields: [string, string | null][] = [
    [LABELS.who, t.owner],
    [LABELS.when, t.due],
    [LABELS.doneWhen, t.doneWhen],
  ];
  for (const [label, value] of fields) {
    if (!value) continue;
    lines.push(new Paragraph({ indent: { left: 720 }, children: [new TextRun({ text: `${label}: `, color: "666666" }), new TextRun({ text: value })] }));
  }
  return lines;
}

export async function meetingDocx(m: ExportMeeting): Promise<Buffer> {
  const children: Paragraph[] = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: m.title })] }),
    new Paragraph({ children: [new TextRun({ text: m.orgName, bold: true }), meta(`  ·  ${m.when}`), ...(m.isTest ? [meta(`  ·  ${LABELS.test}`)] : [])] }),
  ];
  if (m.attendees.length) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(LABELS.attendees)] }));
    children.push(new Paragraph({ children: [new TextRun(m.attendees.join(", "))] }));
  }
  if (m.sections?.length) {
    // The document, as the meeting page and the share link show it: each heading, its prepared note, its lines.
    for (const sec of m.sections) {
      children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(sec.heading)] }));
      for (const line of sec.note) children.push(new Paragraph({ children: [meta(line)] }));
      for (const line of sec.lines) children.push(new Paragraph({ children: [new TextRun(line)] }));
    }
  } else {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(LABELS.decisions)] }));
    if (m.decisions.length) {
      for (const d of m.decisions) children.push(new Paragraph({ bullet: { level: 0 }, children: [new TextRun(d.text)] }));
    } else children.push(new Paragraph({ children: [meta(LABELS.noDecisions)] }));
  }
  children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, children: [new TextRun(LABELS.tasks)] }));
  if (m.tasks.length) for (const t of m.tasks) children.push(...taskParagraphs(t));
  else children.push(new Paragraph({ children: [meta(LABELS.noTasks)] }));
  children.push(new Paragraph({ spacing: { before: 480 }, alignment: AlignmentType.LEFT, children: [meta(LABELS.footer)] }));

  const doc = new Document({
    creator: "Simon Says",
    title: m.title,
    description: `${m.orgName} – ${m.date}`,
    styles: { default: { document: { run: { font: "Calibri", size: 22 } } } },
    sections: [{ children }],
  });
  return Packer.toBuffer(doc);
}
