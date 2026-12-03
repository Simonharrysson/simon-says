import { createDeflate, createDeflateRaw } from "node:zlib";
import PDFDocument from "pdfkit";
import { describe, expect, it } from "vitest";
import { parseInSandbox, SandboxBusyError, SandboxLimitError } from "./parse-sandbox";
import { pdfInflateOk } from "./pdf-guard";
import { extractUploadText } from "./upload-file";

// Decompression bombs and runaway parsers (security review of #118): refused or killed, never an
// out-of-memory server. Fictional content only.

/** `mb` megabytes of zeros, zlib-deflated in chunks (the test never holds the inflated bytes). */
function deflatedZeros(mb: number, raw = false): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const z = raw ? createDeflateRaw({ level: 9 }) : createDeflate({ level: 9 });
    const out: Buffer[] = [];
    z.on("data", (c: Buffer) => out.push(c));
    z.on("end", () => resolve(Buffer.concat(out)));
    z.on("error", reject);
    const chunk = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < mb; i++) z.write(chunk);
    z.end();
  });
}

/** A one-page PDF whose content stream is `stream` with the given filter (offsets need not be exact for pdf.js). */
function pdfWithStream(stream: Buffer, filter: string): Uint8Array {
  const head = Buffer.from(
    `%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj\n4 0 obj << /Length ${stream.length} /Filter ${filter} >>\nstream\n`,
    "latin1",
  );
  const tail = Buffer.from("\nendstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n", "latin1");
  return new Uint8Array(Buffer.concat([head, stream, tail]));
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

describe("PDF decompression bombs", () => {
  it("a small, high-ratio PDF (200 KB → 200 MB) is refused before pdf.js, quickly and without the memory", async () => {
    const bomb = pdfWithStream(await deflatedZeros(200), "/FlateDecode");
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(pdfInflateOk(bomb)).toEqual({ ok: false, reason: "inflate" });
    const rss = process.memoryUsage.rss();
    const started = performance.now();
    await expect(extractUploadText(bomb, "pdf")).rejects.toThrow("pdf rejected: inflate");
    expect(performance.now() - started).toBeLessThan(5000);
    expect(process.memoryUsage.rss() - rss).toBeLessThan(200 * 1024 * 1024);
  });

  it("an LZW stream (another unbounded expander) is refused; a normal PDF passes and reads", async () => {
    expect(pdfInflateOk(pdfWithStream(Buffer.from("abc"), "/LZWDecode"))).toEqual({ ok: false, reason: "filter" });
    const ok = await pdfOf(["Protokoll bokcirkeln", "§1 Mötets öppnande"]);
    expect(pdfInflateOk(ok)).toEqual({ ok: true });
    expect(await extractUploadText(ok, "pdf")).toContain("Mötets öppnande");
  });

  it("the measuring itself is capped by zlib, not by the file's declared /Length", async () => {
    const lying = pdfWithStream(await deflatedZeros(80), "[/FlateDecode]");
    expect(pdfInflateOk(lying)).toEqual({ ok: false, reason: "inflate" });
    expect(pdfInflateOk(lying, 100 * 1024 * 1024)).toEqual({ ok: true });
  });
});

describe("PDF pre-measure: no dictionary trick hides a stream (security re-check of 277aa863)", () => {
  const mk = (dict: string, data: Buffer) =>
    new Uint8Array(Buffer.concat([Buffer.from(`%PDF-1.7\n1 0 obj\n${dict}\nstream\n`, "latin1"), data, Buffer.from("\nendstream\nendobj\n", "latin1")]));

  it("a nested /DecodeParms after the /Filter", async () => {
    expect(pdfInflateOk(mk("<< /Length 1 /Filter /FlateDecode /DecodeParms << /Columns 1 >> >>", await deflatedZeros(80)))).toEqual({ ok: false, reason: "inflate" });
  });

  it("an indirect /Filter (9 0 R), or no /Filter at all", async () => {
    const bomb = await deflatedZeros(80);
    expect(pdfInflateOk(mk("<< /Length 1 /Filter 9 0 R >>", bomb))).toEqual({ ok: false, reason: "inflate" });
    expect(pdfInflateOk(mk("<< /Length 1 >>", bomb))).toEqual({ ok: false, reason: "inflate" });
  });

  it("a fake `endstream` inside a stored deflate block, the bomb after it", async () => {
    const txt = Buffer.from("endstream");
    const stored = Buffer.concat([Buffer.from([0x00, txt.length, 0, ~txt.length & 0xff, 0xff]), txt]);
    const raw = await deflatedZeros(80, true);
    expect(pdfInflateOk(mk("<< /Length 1 /Filter /FlateDecode >>", Buffer.concat([Buffer.from([0x78, 0x9c]), stored, raw])))).toEqual({ ok: false, reason: "inflate" });
  });

  it("a filter name disguised with hex escapes (/LZW#44ecode, /Fl#61teDecode) is refused", () => {
    expect(pdfInflateOk(mk("<< /Filter /LZW#44ecode >>", Buffer.from("x")))).toEqual({ ok: false, reason: "filter" });
    expect(pdfInflateOk(mk("<< /Filter /Fl#61teDecode >>", Buffer.from("x")))).toEqual({ ok: false, reason: "filter" });
  });
});

describe("the parse sandbox", () => {
  it("is killed at its time limit (its work stops), and a crashing parse is an error, never a hang", async () => {
    const pdf = await pdfOf(["Protokoll"]);
    await expect(parseInSandbox({ kind: "pdf-text", maxPages: 10 }, pdf, { timeoutMs: 1 })).rejects.toBeInstanceOf(SandboxLimitError);
    await expect(parseInSandbox({ kind: "docx-text" }, new Uint8Array([1, 2, 3]))).rejects.toThrow();
  });

  it("runs one parse at a time per instance: the next waits its turn, or is told to retry", async () => {
    const pdf = await pdfOf(["Protokoll", "§1 Mötets öppnande"]);
    const first = parseInSandbox({ kind: "pdf-text", maxPages: 10 }, pdf);
    const waits = parseInSandbox({ kind: "pdf-text", maxPages: 10 }, pdf, { waitMs: 10_000 });
    const busy = parseInSandbox({ kind: "pdf-text", maxPages: 10 }, pdf, { waitMs: 1 });
    await expect(busy).rejects.toBeInstanceOf(SandboxBusyError);
    expect(await first).toContain("Mötets öppnande");
    expect(await waits).toContain("Mötets öppnande");
  });

  it("is killed at its memory limit", async () => {
    // A stream the guard can't measure (ASCIIHex first) inflating to 300 MB: only the watchdog stops it.
    const hex = Buffer.from((await deflatedZeros(300)).toString("hex") + ">", "latin1");
    const bomb = pdfWithStream(hex, "[/ASCIIHexDecode /FlateDecode]");
    expect(pdfInflateOk(bomb)).toEqual({ ok: true });
    const err = await parseInSandbox({ kind: "pdf-text", maxPages: 10 }, bomb, { memoryMb: 128 }).catch((e: unknown) => e);
    // The worker is killed (heap limit or the watchdog): no result, the process stays.
    expect(err).toBeInstanceOf(SandboxLimitError);
    expect((err as SandboxLimitError).limit).toBe("memory");
  }, 30_000);
});
