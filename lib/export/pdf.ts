import "server-only";
import PDFDocument from "pdfkit";
import { DECISION_MARK, TASK_MARK } from "@/lib/docs/format-render";
import { LABELS, type ExportMeeting } from "./model";

// The meeting as a PDF (pdfkit, Helvetica: one of PDF's standard fonts, nothing embedded or
// fetched). Those fonts encode WinAnsi (Latin-1 plus –, —, “ ” and €), which holds Swedish and the
// other Western European letters; anything outside it becomes its closest plain letter (Ł → L) or
// "?" (`pdfSafe`), so a name never breaks the file. Text wraps at the margins; long lists break pages.

/** WinAnsi's characters beyond Latin-1 (pdfkit's standard-font encoding). */
const WIN_ANSI_EXTRA = new Set("€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ");

export function pdfSafe(text: string): string {
  let out = "";
  for (const ch of text.normalize("NFC")) {
    const code = ch.codePointAt(0)!;
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || WIN_ANSI_EXTRA.has(ch)) {
      out += ch;
      continue;
    }
    if (ch === "\n" || ch === "\t") {
      out += " ";
      continue;
    }
    if (ch === "→") {
      out += "->";
      continue;
    }
    // A letter with a mark Latin-1 lacks (ł, ő, č): its base letter, when that is plain.
    const base = ch.normalize("NFKD").replace(/[̀-ͯ]/g, "");
    const plain = { "ł": "l", "Ł": "L", "đ": "d", "Đ": "D", "ı": "i" }[ch] ?? (base.length === 1 && base.codePointAt(0)! < 0x7f ? base : "?");
    out += plain;
  }
  return out;
}

/** A task line's done mark (lib/docs/format-render.ts: "<line>. ✓ klart"). */
const DONE_SUFFIX = / ✓ klart$/;

/**
 * A document line as the PDF writes it. Its marks (✓ a decision, ☐ a task, "✓ klart" a done task)
 * are outside WinAnsi and would print as "?": the PDF says them in words, as its own lists do
 * ("Beslut", "•" for a task, "(Klar)"). A fact's "– " is WinAnsi and stays.
 */
export function pdfLine(line: string): string {
  let out = line;
  if (out.startsWith(DECISION_MARK)) out = `${LABELS.decisions}: ${out.slice(DECISION_MARK.length)}`;
  else if (out.startsWith(TASK_MARK)) out = `•  ${out.slice(TASK_MARK.length)}`;
  out = out.replace(DONE_SUFFIX, ` (${LABELS.done})`);
  return pdfSafe(out);
}

const INK = "#1a1a1a";
const MUTED = "#666666";

export function meetingPdf(m: ExportMeeting): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 56, info: { Title: pdfSafe(m.title), Author: "Simon Says", Creator: "Simon Says" } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    const s = pdfSafe;

    doc.font("Helvetica-Bold").fontSize(20).fillColor(INK).text(s(m.title));
    doc.moveDown(0.3);
    doc.font("Helvetica").fontSize(10).fillColor(MUTED).text(s(`${m.orgName}  ·  ${m.when}${m.isTest ? `  ·  ${LABELS.test}` : ""}`));

    const heading = (text: string) => {
      doc.moveDown(1.2);
      doc.font("Helvetica-Bold").fontSize(13).fillColor(INK).text(s(text));
      doc.moveDown(0.4);
    };
    const body = () => doc.font("Helvetica").fontSize(11).fillColor(INK);

    if (m.attendees.length) {
      heading(LABELS.attendees);
      body().text(s(m.attendees.join(", ")));
    }

    if (m.sections?.length) {
      // The document, as the meeting page and the share link show it: each heading, its prepared note, its lines.
      for (const sec of m.sections) {
        heading(sec.heading);
        for (const line of sec.note) doc.font("Helvetica").fontSize(10).fillColor(MUTED).text(s(line));
        if (sec.note.length && sec.lines.length) doc.moveDown(0.25);
        for (const line of sec.lines) {
          body().text(pdfLine(line));
          doc.moveDown(0.2);
        }
      }
    } else {
      heading(LABELS.decisions);
      if (!m.decisions.length) body().fillColor(MUTED).text(s(LABELS.noDecisions));
      for (const d of m.decisions) {
        body().text(s(`•  ${d.text}`), { indent: 0 });
        doc.moveDown(0.25);
      }
    }

    heading(LABELS.tasks);
    if (!m.tasks.length) body().fillColor(MUTED).text(s(LABELS.noTasks));
    for (const t of m.tasks) {
      doc.font("Helvetica-Bold").fontSize(11).fillColor(INK).text(s(`•  ${t.text}`), { continued: t.done });
      if (t.done) doc.font("Helvetica").fillColor(MUTED).fontSize(9).text(s(`   (${LABELS.done})`));
      const fields: [string, string | null][] = [
        [LABELS.who, t.owner],
        [LABELS.when, t.due],
        [LABELS.doneWhen, t.doneWhen],
      ];
      for (const [label, value] of fields) {
        if (value) doc.font("Helvetica").fontSize(10).fillColor(MUTED).text(s(`${label}: `), { indent: 14, continued: true }).fillColor(INK).text(s(value));
      }
      doc.moveDown(0.4);
    }

    doc.moveDown(2);
    doc.font("Helvetica").fontSize(8).fillColor(MUTED).text(s(LABELS.footer));
    doc.end();
  });
}
