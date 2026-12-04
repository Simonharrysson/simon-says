import mammoth from "mammoth";
import { extractText, getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";
import type { OrgMeetingPage } from "@/lib/home/meeting";
import { meetingDocx } from "./docx";
import { contentDisposition, exportFilename, exportModel } from "./model";
import { meetingPdf, pdfSafe } from "./pdf";
import { buildDocument } from "@/lib/document/model";
import { VECKOMOTE } from "@/lib/formats/standard";
import { protocolParagraphs } from "./google-doc";

// Fictional data only.
const page: OrgMeetingPage = {
  org: { id: "o1", name: "Hook & Look", kind: "forening" },
  meeting: { id: "m1", startedAt: "2026-11-25T17:05:00Z", endedAt: "2026-11-25T18:30:00Z", status: "done", title: "Styrelsemöte i Linköping", isTest: false },
  decisions: [],
  decisionItems: [
    { itemId: "d1", text: "Vi köper nya flaggor till klubbhuset för 1 200 kr", saidAtMs: 2_512_000 },
    { itemId: "d2", text: "Årsmötet hålls i februari – Öberg och Łukasz bjuder in →", saidAtMs: null },
  ],
  attendees: ["Åsa Öberg, Örjan Ek, Łukasz Nowak"],
  tasks: [
    {
      key: "n:m1:t1", kind: "note", spaceId: "o1", spaceName: "Hook & Look", spaceKind: "forening", meetingId: "m1", itemId: "t1",
      text: "☐ Beställa flaggor", owner: "Örjan Ek", due: "fredag", dueDate: null, doneWhen: "Flaggorna hänger på plats", contextName: null,
      done: false, meetingAt: "2026-11-25T17:05:00Z", position: 1, mine: false, canTick: false, saidAtMs: 600_000,
    },
  ],
  isAdmin: false,
  docUrl: null,
};

describe("meeting export (0074)", () => {
  it("builds the model from what the page shows, with no time figures (no mm:ss)", () => {
    const m = exportModel(page);
    expect(m.date).toBe("2026-11-25");
    expect(m.when).toBe("onsdag 25 november 2026, 18.05–19.30");
    expect(m.decisions[0]).toEqual({ text: "Vi köper nya flaggor till klubbhuset för 1 200 kr" });
    expect(m.tasks[0]).toMatchObject({ text: "Beställa flaggor", owner: "Örjan Ek", due: "fredag", doneWhen: "Flaggorna hänger på plats" });
    // The page's moments (41:52, 10:00) never reach the file (Simon: time figures are rarely needed).
    expect(JSON.stringify(m)).not.toMatch(/\b\d{1,2}:\d{2}\b/);
  });

  it("names the file after the date and the förening; the header stays ASCII with the real name in UTF-8", () => {
    const m = exportModel(page);
    expect(exportFilename(m, "docx")).toBe("Möte 2026-11-25 – Hook & Look.docx");
    expect(exportFilename({ ...m, orgName: 'A/B: "C"' }, "pdf")).toBe("Möte 2026-11-25 – A B C.pdf");
    const header = contentDisposition(exportFilename(m, "pdf"));
    expect(header).toMatch(/^attachment; filename="Mote 2026-11-25 - Hook & Look\.pdf"; filename\*=UTF-8''/);
    expect(/^[\x20-\x7e]*$/.test(header)).toBe(true);
    expect(decodeURIComponent(header.split("UTF-8''")[1])).toBe("Möte 2026-11-25 – Hook & Look.pdf");
    const odd = contentDisposition("Möte 2026-11-25 – Kör (Alt*) 'B'!.pdf");
    expect(odd.split("UTF-8''")[1]).not.toMatch(/['()*!]/);
    expect(decodeURIComponent(odd.split("UTF-8''")[1])).toBe("Möte 2026-11-25 – Kör (Alt*) 'B'!.pdf");
  });

  it("writes a Word file whose text keeps every Swedish character (and the rest of Unicode)", async () => {
    const buf = await meetingDocx(exportModel(page));
    expect(buf.subarray(0, 2).toString()).toBe("PK");
    const { value } = await mammoth.extractRawText({ buffer: buf });
    for (const s of ["Styrelsemöte i Linköping", "Närvarande", "Åsa Öberg, Örjan Ek, Łukasz Nowak", "Beslut", "Årsmötet hålls i februari – Öberg och Łukasz bjuder in →", "Uppgifter", "Beställa flaggor", "Vem: Örjan Ek", "När: fredag", "Klart när: Flaggorna hänger på plats"]) {
      expect(value).toContain(s);
    }
    expect(value).not.toContain("Sades");
    expect(value).not.toMatch(/\b\d{1,2}:\d{2}\b/);
  });

  it("writes a PDF whose text keeps å, ä, ö, the dash, and replaces only what the font lacks", async () => {
    const buf = await meetingPdf(exportModel(page));
    expect(buf.subarray(0, 5).toString()).toBe("%PDF-");
    const { text } = await extractText(await getDocumentProxy(new Uint8Array(buf)), { mergePages: true });
    const flat = text.replace(/\s+/g, " ");
    for (const s of ["Styrelsemöte i Linköping", "Närvarande", "Åsa Öberg, Örjan Ek, Lukasz Nowak", "Årsmötet hålls i februari – Öberg och Lukasz bjuder in ->", "Beställa flaggor", "Klart när: Flaggorna hänger på plats"]) {
      expect(flat).toContain(s);
    }
    expect(flat).not.toContain("Sades");
    expect(flat).not.toMatch(/\b\d{1,2}:\d{2}\b/);
    expect(pdfSafe("åäö ÅÄÖ é ü – “x” € Ł ő 漢 🙂")).toBe("åäö ÅÄÖ é ü – “x” € L o ? ?");
  });

  it("an empty meeting still makes a file that says so", async () => {
    const empty = exportModel({ ...page, decisionItems: [], tasks: [], attendees: [] });
    const { value } = await mammoth.extractRawText({ buffer: await meetingDocx(empty) });
    expect(value).toContain("Inga beslut.");
    expect(value).toContain("Inga uppgifter.");
  });

  // Förbered möte (0096): the downloads follow the document the page and the share link show, so a
  // prepared note stands under its heading in Word, PDF and Google Docs alike.
  it("follows the document: headings, the prepared note under its heading, lines in place, then the tasks", async () => {
    const outline = [
      { key: "ag-1", label: "Från förra veckan", role: "followup" as const },
      { key: "ag-2", label: "Budget för våren", role: "topic" as const, note: "Anna visar siffrorna" },
    ];
    const doc = buildDocument({
      meeting: { id: "m1", started_at: "2026-11-25T17:05:00Z", ended_at: "2026-11-25T18:30:00Z", layout: "format", agenda_outline: outline, agenda_roles: { "ag-1": "followup", "ag-2": "topic" } },
      rows: [{ meeting_id: "m1", id: "n1", section: "decision", kind: "decision", anchor: "ag-2", text: "Vi köper nya flaggor", position: 1, locked: false, deleted_by_human: false } as never],
      profile: VECKOMOTE,
    });
    const model = exportModel(page, doc);
    expect(model.sections?.find((x) => x.heading === "Budget för våren")).toMatchObject({ note: ["Anna visar siffrorna"] });

    const { value } = await mammoth.extractRawText({ buffer: await meetingDocx(model) });
    const at = (t: string) => value.indexOf(t);
    expect(at("Budget för våren")).toBeGreaterThan(-1);
    expect(at("Anna visar siffrorna")).toBeGreaterThan(at("Budget för våren"));
    expect(at("Vi köper nya flaggor")).toBeGreaterThan(at("Anna visar siffrorna"));
    expect(at("Beställa flaggor")).toBeGreaterThan(at("Vi köper nya flaggor"));

    const { text } = await extractText(await getDocumentProxy(new Uint8Array(await meetingPdf(model))), { mergePages: true });
    const flat = text.replace(/\s+/g, " ");
    expect(flat.indexOf("Anna visar siffrorna")).toBeGreaterThan(flat.indexOf("Budget för våren"));

    const paras = protocolParagraphs(doc, { name: "Hook & Look" }).map((p) => p.text);
    expect(paras.indexOf("Anna visar siffrorna")).toBe(paras.indexOf("Budget för våren") + 1);
  });

  // The document's lines carry ✓ (a decision, a task's "✓ klart") and ☐ (a task), which the PDF's
  // built-in font lacks: the PDF says them in words instead of "?". Word keeps the marks as they are.
  it("the PDF says the document's ✓ and ☐ in words, never as ?", async () => {
    const model = {
      ...exportModel(page),
      sections: [
        {
          heading: "Anteckningar",
          note: [],
          lines: ["– Kassan är god", "✓ Vi köper nya flaggor", "☐ Kassör: Boka lokal (fredag).", "☐ Ordförande: Skicka kallelsen. ✓ klart"],
        },
      ],
    };
    const { text } = await extractText(await getDocumentProxy(new Uint8Array(await meetingPdf(model))), { mergePages: true });
    const flat = text.replace(/\s+/g, " ");
    expect(flat).toContain("– Kassan är god");
    expect(flat).toContain("Beslut: Vi köper nya flaggor");
    expect(flat).toContain("•  Kassör: Boka lokal (fredag).".replace(/\s+/g, " "));
    expect(flat).toContain("• Ordförande: Skicka kallelsen. (Klar)");
    expect(flat).not.toContain("?");

    const { value } = await mammoth.extractRawText({ buffer: await meetingDocx(model) });
    expect(value).toContain("✓ Vi köper nya flaggor");
    expect(value).toContain("☐ Kassör: Boka lokal (fredag).");
  });
});
