import type { DocsRequest } from "@/lib/google/docs";
import type { DocGroup, MeetingDocument } from "@/lib/document/model";
import { SIGNATURE_BLANK } from "@/lib/formats/skeleton";
import { LABELS, stockholmDate } from "./model";

// "Spara i Google Docs" (PR D, 0094): the meeting's final protocol as one Google Doc, written once
// at the end. The same document the app shows (lib/document/model.ts buildDocument): title, date,
// who was there, the template's own wording, the agenda items or topics with their lines exactly
// as the Doc writer renders them (DocLine.docLine: "– fact", "✓ decision", "☐ task"), the tasks
// section and the signature lines. Swedish labels (the org's own record, as Ladda ner). Pure.

export interface ProtocolParagraph {
  text: string;
  style: "TITLE" | "HEADING_2" | "NORMAL_TEXT";
}

const TZ = "Europe/Stockholm";
const clock = (iso: string) =>
  new Intl.DateTimeFormat("sv-SE", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: TZ }).format(new Date(iso)).replace(":", ".");

/** One line of text: no line breaks inside a paragraph (a break would start a new one). */
const oneLine = (s: string) =>
  s
    .normalize("NFC")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/g, " ")
    .replace(/\s*\n\s*/g, " ")
    .trim();

function groupLabel(g: DocGroup, n: number): string {
  if (g.label) return g.label;
  if (g.key === "tasks") return "Att göra";
  if (g.key === "notes") return "Anteckningar";
  return `Punkt ${n}`;
}

export function protocolParagraphs(doc: MeetingDocument, org: { name: string }): ProtocolParagraph[] {
  const date = stockholmDate(doc.startedAt);
  const out: ProtocolParagraph[] = [];
  const push = (text: string, style: ProtocolParagraph["style"] = "NORMAL_TEXT") => {
    const t = oneLine(text);
    if (t) out.push({ text: t, style });
  };
  push(doc.title || `Möte ${date}`, "TITLE");
  push(`${org.name} · ${date}, ${clock(doc.startedAt)}${doc.endedAt ? `–${clock(doc.endedAt)}` : ""}`);
  for (const p of doc.fixed?.before ?? []) push(p);
  if (doc.attendees.length) push(`${LABELS.attendees}: ${doc.attendees.join(", ")}`);
  let n = 0;
  for (const g of doc.groups) {
    if (g.key.startsWith("ag-")) n++;
    push(groupLabel(g, n), "HEADING_2");
    for (const l of g.lines) push(l.docLine || l.text);
  }
  if (doc.tasks && doc.tasks.lines.length) {
    push(groupLabel(doc.tasks, n), "HEADING_2");
    for (const l of doc.tasks.lines) push(l.docLine || l.text);
  }
  for (const p of doc.fixed?.after ?? []) push(p);
  for (const role of doc.fixed?.signatures ?? []) push(`${role}: ${SIGNATURE_BLANK}`);
  push(LABELS.footer);
  return out;
}

/**
 * The Docs requests that write `paragraphs` into an empty tab: one insert at the start, then each
 * paragraph's style. Indexes are UTF-16 code units, as JavaScript string lengths (and Docs) count.
 */
export function protocolRequests(tabId: string, paragraphs: ProtocolParagraph[]): DocsRequest[] {
  if (!paragraphs.length) return [];
  const text = paragraphs.map((p) => p.text).join("\n");
  const requests: DocsRequest[] = [{ insertText: { location: { tabId, index: 1 }, text } }];
  let at = 1;
  for (const p of paragraphs) {
    const end = at + p.text.length;
    if (p.style !== "NORMAL_TEXT") {
      requests.push({
        updateParagraphStyle: { range: { tabId, startIndex: at, endIndex: end }, paragraphStyle: { namedStyleType: p.style }, fields: "namedStyleType" },
      });
    }
    at = end + 1;
  }
  return requests;
}
