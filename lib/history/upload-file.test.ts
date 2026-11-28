import { deflateRawSync } from "node:zlib";
import { Document, Packer, Paragraph } from "docx";
import PDFDocument from "pdfkit";
import { describe, expect, it } from "vitest";
import { claimedKind, decodeText, docxDirectoryOk, extractUploadText, sniff, splitUpload, uploadPathOk, uploadTitle, withTimeout } from "./upload-file";

// Fictional minutes only.
const MINUTES = [
  "Protokoll styrelsemöte 2025-09-04",
  "§1 Mötets öppnande",
  "§2 Ekonomi: Åsa redovisade kassan.",
  "§3 Beslut: Vi köper nya flaggor.",
  "",
  "Protokoll styrelsemöte 2025-10-02",
  "§1 Mötets öppnande",
  "§2 Örjan beställer flaggor till fredag.",
  "§3 Övrigt: inget.",
].join("\n");

async function docxOf(lines: string[]): Promise<Uint8Array> {
  return new Uint8Array(await Packer.toBuffer(new Document({ sections: [{ children: lines.map((l) => new Paragraph(l)) }] })));
}
function pdfOf(lines: string[]): Promise<Uint8Array> {
  return new Promise((resolve) => {
    const doc = new PDFDocument();
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    for (const l of lines) doc.text(l);
    doc.end();
  });
}
const enc = (s: string) => new TextEncoder().encode(s);

/**
 * A minimal zip with one entry `name` holding `data` (stored, or deflated when `deflate`), its
 * declared uncompressed size `declared` (a forged size when it differs from the real one).
 */
function zipWith(name: string, data: Uint8Array, opts: { deflate?: boolean; declared?: number } = {}): Uint8Array {
  const n = enc(name);
  const body = opts.deflate ? new Uint8Array(deflateRawSync(data)) : data;
  const local = new Uint8Array(30 + n.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(8, opts.deflate ? 8 : 0, true);
  lv.setUint32(18, body.length, true);
  lv.setUint32(22, opts.declared ?? data.length, true);
  lv.setUint16(26, n.length, true);
  local.set(n, 30);
  const central = new Uint8Array(46 + n.length);
  const cv = new DataView(central.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(10, opts.deflate ? 8 : 0, true);
  cv.setUint32(20, body.length, true);
  cv.setUint32(24, opts.declared ?? data.length, true);
  cv.setUint16(28, n.length, true);
  cv.setUint32(42, 0, true);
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

describe("old minutes from files (0074): validation", () => {
  it("accepts only .pdf, .docx and .txt by name, and only the org's own object paths", () => {
    expect(claimedKind("Protokoll 2025.PDF")).toBe("pdf");
    expect(claimedKind("protokoll.docx")).toBe("docx");
    expect(claimedKind("anteckningar.txt")).toBe("txt");
    for (const n of ["protokoll.doc", "protokoll.exe", "protokoll", "x.pdf.exe", "bild.png"]) expect(claimedKind(n)).toBeNull();
    const org = "11111111-1111-4111-8111-111111111111";
    const file = "22222222-2222-4222-8222-222222222222";
    expect(uploadPathOk(`${org}/${file}.pdf`, org)).toBe(true);
    expect(uploadPathOk(`${org}/${file}.exe`, org)).toBe(false);
    expect(uploadPathOk(`33333333-3333-4333-8333-333333333333/${file}.pdf`, org)).toBe(false);
    expect(uploadPathOk(`${org}/../${file}.pdf`, org)).toBe(false);
    expect(uploadPathOk(`${org}/${file}.pdf/x`, org)).toBe(false);
    expect(uploadPathOk(42, org)).toBe(false);
  });

  it("sniffs the type from the bytes and refuses a renamed or disguised file", async () => {
    const pdf = await pdfOf(["Hej"]);
    const docx = await docxOf(["Hej"]);
    expect(sniff(pdf, "pdf")).toEqual({ ok: true, kind: "pdf" });
    expect(sniff(docx, "docx")).toEqual({ ok: true, kind: "docx" });
    expect(sniff(enc("Hej på dig\n"), "txt")).toEqual({ ok: true, kind: "txt" });
    // Renamed: a PDF called .txt, a .docx called .pdf, an executable called .txt.
    expect(sniff(pdf, "txt")).toEqual({ ok: false, reason: "type" });
    expect(sniff(docx, "pdf")).toEqual({ ok: false, reason: "type" });
    expect(sniff(new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03]), "txt")).toEqual({ ok: false, reason: "type" });
    expect(sniff(new Uint8Array([0x7f, 0x45, 0x4c, 0x46]), "txt")).toEqual({ ok: false, reason: "type" });
    expect(sniff(new Uint8Array(), "txt")).toEqual({ ok: false, reason: "empty" });
    expect(sniff(new Uint8Array(10 * 1024 * 1024 + 1).fill(0x41), "txt")).toEqual({ ok: false, reason: "size" });
  });

  it("inflates a .docx itself with a hard cap: no main part, a zip bomb or a forged size is not a .docx", () => {
    const xml = enc("<w:document/>");
    expect(docxDirectoryOk(zipWith("word/document.xml", xml))).toBe(true);
    expect(docxDirectoryOk(zipWith("word/document.xml", xml, { deflate: true }))).toBe(true);
    expect(docxDirectoryOk(zipWith("xl/workbook.xml", xml))).toBe(false);
    // 30 MB of zeros deflate to ~30 KB; the zip claims 1 000 bytes. Inflating it shows the truth.
    const bomb = new Uint8Array(30 * 1024 * 1024);
    expect(docxDirectoryOk(zipWith("word/document.xml", bomb, { deflate: true, declared: 1000 }))).toBe(false);
    expect(docxDirectoryOk(zipWith("word/document.xml", bomb, { deflate: true }))).toBe(false);
    expect(docxDirectoryOk(enc("PK\u0003\u0004 not really a zip"))).toBe(false);
    expect(sniff(zipWith("word/document.xml", bomb, { deflate: true, declared: 1000 }), "docx")).toEqual({ ok: false, reason: "type" });
    expect(sniff(zipWith("xl/workbook.xml", xml), "docx")).toEqual({ ok: false, reason: "type" });
  });

  it("decodes UTF-8, and old Windows-1252 text, with Swedish letters intact", () => {
    expect(decodeText(enc("﻿Åsa och Örjan"))).toBe("Åsa och Örjan");
    expect(decodeText(new Uint8Array([0xc5, 0x73, 0x61, 0x20, 0xf6, 0x96]))).toBe("Åsa ö–");
  });

  it("extracts the text of each kind and splits it into meetings like a Drive Doc", async () => {
    const lines = MINUTES.split("\n");
    for (const [bytes, kind] of [
      [enc(MINUTES), "txt"],
      [await docxOf(lines), "docx"],
      [await pdfOf(lines), "pdf"],
    ] as const) {
      const text = await extractUploadText(bytes, kind);
      expect(text).toContain("Åsa redovisade kassan");
      expect(text).toContain("Örjan beställer flaggor");
      const split = splitUpload(uploadTitle("Styrelsen_2025.docx"), text);
      expect(split.ok).toBe(true);
      if (split.ok) expect(split.sections.map((s) => s.date)).toEqual(["2025-09-04", "2025-10-02"]);
    }
  });

  it("an empty or image-only file has no text", async () => {
    expect(await extractUploadText(await pdfOf([]), "pdf")).toBe("");
    expect(splitUpload("x", "").ok).toBe(false);
  });

  it("tidies the file name used as the title", () => {
    expect(uploadTitle("Styrelsen_2025-09.docx")).toBe("Styrelsen 2025-09");
    expect(uploadTitle(".pdf")).toBe("Protokoll");
  });
});

describe("the PDF read's time limit", () => {
  it("rejects work that takes longer than the limit, passes work that doesn't", async () => {
    await expect(withTimeout(new Promise((r) => setTimeout(() => r("late"), 200)), 20)).rejects.toThrow("timed out");
    await expect(withTimeout(Promise.resolve("ok"), 1000)).resolves.toBe("ok");
  });
});
