import type { MeetingDocument } from "@/lib/document/model";
import type { OrgMeetingPage } from "@/lib/home/meeting";
import { documentSections, type ExportSection } from "./sections";

// "Ladda ner" (0074): a meeting as a file (Word or PDF), for ANY meeting, with or without a Google
// Doc. Built only from what the meeting page shows the viewer (`loadOrgMeeting`: the same
// visibility rules, guests included): title, date, who was there, the decisions and the tasks with
// Vem / När / Klart när. No time figures (no "41:52": rarely needed), never the transcript itself. Pure.

export interface ExportMeeting {
  orgName: string;
  title: string;
  /** "2026-11-25" (Stockholm). */
  date: string;
  /** "onsdag 25 november 2026, 18.05–19.30" (Stockholm). */
  when: string;
  attendees: string[];
  decisions: { text: string }[];
  tasks: { text: string; owner: string | null; due: string | null; doneWhen: string | null; done: boolean }[];
  isTest: boolean;
  /**
   * The document's headings with their notes and lines (the meeting page's and the share link's
   * document, as the viewer sees it). Present: the file follows it, decisions in place under their
   * heading, then the tasks with their fields. Absent (no document read): decisions and tasks.
   */
  sections?: ExportSection[];
}

export type ExportFormat = "docx" | "pdf";
export const isExportFormat = (v: unknown): v is ExportFormat => v === "docx" || v === "pdf";

const TZ = "Europe/Stockholm";
const clean = (s: string | null | undefined) => (s ?? "").normalize("NFC").replace(/^☐\s*/, "").replace(/\s+/g, " ").trim();

export function stockholmDate(iso: string): string {
  return new Intl.DateTimeFormat("sv-SE", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: TZ }).format(new Date(iso));
}

function when(startedAt: string, endedAt: string | null | undefined): string {
  const day = new Intl.DateTimeFormat("sv-SE", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: TZ }).format(new Date(startedAt));
  const clock = (iso: string) => new Intl.DateTimeFormat("sv-SE", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: TZ }).format(new Date(iso)).replace(":", ".");
  return `${day}, ${clock(startedAt)}${endedAt ? `–${clock(endedAt)}` : ""}`;
}

export function exportModel(page: OrgMeetingPage, doc?: MeetingDocument | null): ExportMeeting {
  const decisions = page.decisionItems ?? page.decisions.map((text) => ({ itemId: "", text, saidAtMs: null }));
  const date = stockholmDate(page.meeting.startedAt);
  return {
    orgName: clean(page.org.name),
    title: clean(page.meeting.title) || `Möte ${date}`,
    date,
    when: when(page.meeting.startedAt, page.meeting.endedAt),
    attendees: (page.attendees ?? []).map(clean).filter(Boolean),
    decisions: decisions.map((d) => ({ text: clean(d.text) })).filter((d) => d.text),
    tasks: page.tasks
      .map((x) => ({
        text: clean(x.text),
        owner: clean(x.owner) || null,
        due: clean(x.due) || null,
        doneWhen: clean(x.doneWhen) || null,
        done: x.done,
      }))
      .filter((x) => x.text),
    isTest: page.meeting.isTest,
    ...(doc ? { sections: documentSections(doc).map((x) => ({ heading: clean(x.heading), note: x.note.map(clean).filter(Boolean), lines: x.lines.map(clean).filter(Boolean) })) } : {}),
  };
}

/** "Möte 2026-11-25 – Hook & Look.docx": the org's name without anything a file system refuses. */
export function exportFilename(m: Pick<ExportMeeting, "date" | "orgName">, format: ExportFormat): string {
  const org = m.orgName.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Simon Says";
  return `Möte ${m.date} – ${org}.${format}`;
}

/**
 * The Content-Disposition for that name: an ASCII fallback (`filename=`, å→a, – → -) and the real
 * name as RFC 5987 UTF-8 (`filename*=`). A header value must be ASCII (a ByteString).
 */
export function contentDisposition(filename: string): string {
  const ascii = filename
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[–—]/g, "-")
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\]/g, "_");
  // RFC 5987 attr-char: encodeURIComponent leaves ' ( ) * (and !) bare; they must be encoded too.
  const utf8 = encodeURIComponent(filename).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

/** The labels, Swedish (the documents are the förening's own record; the app's language may differ). */
export const LABELS = {
  attendees: "Närvarande",
  decisions: "Beslut",
  tasks: "Uppgifter",
  noDecisions: "Inga beslut.",
  noTasks: "Inga uppgifter.",
  who: "Vem",
  when: "När",
  doneWhen: "Klart när",
  done: "Klar",
  test: "Testmöte",
  footer: "Skapat i Simon Says",
} as const;
