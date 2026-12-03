import { deflateRawSync } from "node:zlib";
import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow } from "docx";
import PDFDocument from "pdfkit";
import { describe, expect, it } from "vitest";
import { claimedTemplateKind, MAX_TEMPLATE_BYTES, sniffTemplate, templateKey, templateOutline } from "./file";
import { outlineStructure } from "./outline";

// Fictional protocols only.

const ORG = "11111111-1111-4111-8111-111111111111";
const TPL = "22222222-2222-4222-8222-222222222222";
const enc = (s: string) => new TextEncoder().encode(s);

async function docx(): Promise<Uint8Array> {
  const cell = (text: string) => new TableCell({ children: [new Paragraph(text)] });
  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({ text: "Protokoll bokcirkeln 2025-03-04", heading: HeadingLevel.HEADING_1 }),
          new Table({ rows: [new TableRow({ children: [cell("Datum"), cell("2025-03-04")] }), new TableRow({ children: [cell("Närvarande"), cell("Mio, Kai")] })] }),
          new Paragraph({ text: "Dagordning", heading: HeadingLevel.HEADING_2 }),
          new Paragraph("§1 Mötets öppnande"),
          new Paragraph("Mötet öppnades."),
          new Paragraph("§2 Månadens bok"),
          new Paragraph("§3 Övrigt"),
        ],
      },
    ],
  });
  return new Uint8Array(await Packer.toBuffer(doc));
}

function pdf(lines: string[]): Promise<Uint8Array> {
  return new Promise((resolve) => {
    const doc = new PDFDocument();
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    for (const l of lines) doc.text(l);
    doc.end();
  });
}

/** A minimal zip with one deflated entry `name` (as lib/history/upload-file.test.ts builds them). */
function zipWith(name: string, data: Uint8Array): Uint8Array {
  const n = enc(name);
  const body = new Uint8Array(deflateRawSync(data));
  const local = new Uint8Array(30 + n.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(8, 8, true);
  lv.setUint32(18, body.length, true);
  lv.setUint32(22, 100, true); // a forged, small declared size
  lv.setUint16(26, n.length, true);
  local.set(n, 30);
  const central = new Uint8Array(46 + n.length);
  const cv = new DataView(central.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(10, 8, true);
  cv.setUint32(20, body.length, true);
  cv.setUint32(24, 100, true);
  cv.setUint16(28, n.length, true);
  central.set(n, 46);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, central.length, true);
  ev.setUint32(16, local.length + body.length, true);
  const out = new Uint8Array(local.length + body.length + central.length + end.length);
  out.set(local, 0);
  out.set(body, local.length);
  out.set(central, local.length + body.length);
  out.set(end, local.length + body.length + central.length);
  return out;
}

describe("template files: names and keys", () => {
  it("accepts only .docx, .pdf, .txt and .md by name", () => {
    expect(claimedTemplateKind("Protokoll.DOCX")).toBe("docx");
    expect(claimedTemplateKind("mall.md")).toBe("md");
    for (const n of ["mall.docm", "mall.doc", "mall.exe", "mall.md.exe", "mall", "mall.html", 42, null]) expect(claimedTemplateKind(n)).toBeNull();
  });

  it("builds the storage key from ids only: no traversal, no other org's folder shape, no unknown kind", () => {
    expect(templateKey(ORG, TPL, "docx")).toBe(`${ORG}/${TPL}.docx`);
    for (const [org, tpl, kind] of [
      [ORG, "../../etc/passwd", "md"],
      [ORG, `${TPL}/x`, "md"],
      [`${ORG}/..`, TPL, "md"],
      [ORG, TPL, "md/../x"],
      [ORG, TPL, "exe"],
      [ORG, "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA", "md"],
      [ORG, "", "md"],
      [null, TPL, "md"],
    ] as unknown[][]) {
      expect(templateKey(org, tpl, kind), `${org} ${tpl} ${kind}`).toBeNull();
    }
  });
});

describe("template files: content, not the extension", () => {
  it("a renamed file is refused: a PDF claimed as .docx, a zip claimed as .md, binary claimed as .txt", async () => {
    const p = await pdf(["Protokoll"]);
    expect(sniffTemplate(p, "docx")).toEqual({ ok: false, reason: "type" });
    expect(sniffTemplate(p, "pdf")).toEqual({ ok: true, kind: "pdf" });
    expect(sniffTemplate(await docx(), "md")).toEqual({ ok: false, reason: "type" });
    expect(sniffTemplate(new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03]), "txt")).toEqual({ ok: false, reason: "type" });
    expect(sniffTemplate(enc("# Mall\n- punkt"), "md")).toEqual({ ok: true, kind: "md" });
  });

  it("empty and over 5 MB are refused before anything reads them", () => {
    expect(sniffTemplate(new Uint8Array(), "txt")).toEqual({ ok: false, reason: "empty" });
    expect(sniffTemplate(new Uint8Array(MAX_TEMPLATE_BYTES + 1).fill(0x61), "txt")).toEqual({ ok: false, reason: "size" });
  });

  it("a zip bomb (word/document.xml inflating past the cap, with a forged size) is refused, and never reaches mammoth", async () => {
    const bomb = zipWith("word/document.xml", new Uint8Array(25 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(MAX_TEMPLATE_BYTES);
    expect(sniffTemplate(bomb, "docx")).toEqual({ ok: false, reason: "type" });
    await expect(templateOutline(bomb, "docx")).rejects.toThrow("docx rejected");
  });

  it("a zip without word/document.xml (a .docm renamed, an .xlsx) is not a docx", () => {
    expect(sniffTemplate(zipWith("xl/workbook.xml", enc("<x/>")), "docx")).toEqual({ ok: false, reason: "type" });
  });
});

describe("template files: the outline", () => {
  it("a .docx keeps its heading, info table, items and numbering", async () => {
    const s = outlineStructure(await templateOutline(await docx(), "docx"));
    expect(s.title).toBe("Protokoll bokcirkeln");
    expect(s.tableLabels).toEqual(["Datum", "Närvarande"]);
    expect(s.headings.map((h) => h.text)).toEqual(["Dagordning"]);
    // "Månadens bok" is that meeting's topic: it stays in the file.
    expect(s.topItems).toEqual(["Mötets öppnande", "Övrigt"]);
    expect(s.numbering).toBe("paragraph");
    expect(JSON.stringify(s)).not.toMatch(/Mio|Kai|öppnades|2025|Månadens/);
  });

  it("a PDF's text and a Markdown file are read the same way", async () => {
    const fromPdf = outlineStructure(await templateOutline(await pdf(["Veckomöte", "1. Föregående protokoll", "2. Rapporter", "3. Övrigt"]), "pdf"));
    expect(fromPdf.topItems).toEqual(["Föregående protokoll", "Rapporter", "Övrigt"]);
    expect(fromPdf.numbering).toBe("numbered");
    const fromMd = outlineStructure(await templateOutline(enc("# Veckomöte\n\n1. Rapporter\n2. Övrigt\n"), "md"));
    expect(fromMd).toMatchObject({ title: "Veckomöte", topItems: ["Rapporter", "Övrigt"], numbering: "numbered" });
  });
});
