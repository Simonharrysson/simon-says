import { inflateSync } from "node:zlib";

// A PDF's compressed streams, measured before pdf.js reads it (security review of #118): pdf.js
// inflates content streams without a bound, so a 1 MB file could ask for gigabytes. Every
// FlateDecode stream is inflated here with a hard cap on the total output (zlib's
// `maxOutputLength` stops the inflate itself, nothing is trusted from the file's /Length); a file
// over the cap, or with an LZW stream (another unbounded expander), is refused. Streams this can't
// measure (another first filter) are left to the sandbox's memory watchdog (parse-sandbox.ts).
// Pure and linear in the file's size.

/** Everything a protocol's streams may inflate to, together. */
export const MAX_PDF_INFLATED = 64 * 1024 * 1024;
/** Streams looked at (a protocol has tens; a hostile file may claim millions). */
const MAX_STREAMS = 20_000;

export type PdfGuard = { ok: true } | { ok: false; reason: "inflate" | "filter" | "streams" };

export function pdfInflateOk(bytes: Uint8Array, cap = MAX_PDF_INFLATED): PdfGuard {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let budget = cap;
  let at = 0;
  let streams = 0;
  for (;;) {
    const kw = buf.indexOf("stream", at, "latin1");
    if (kw < 0) return { ok: true };
    at = kw + 6;
    // "endstream" is the end of one, not the start of another.
    if (kw >= 3 && buf.toString("latin1", kw - 3, kw) === "end") continue;
    if (++streams > MAX_STREAMS) return { ok: false, reason: "streams" };
    // The stream's dictionary: back to its "<<", at most 4 KB before the keyword.
    const dictStart = buf.lastIndexOf("<<", kw, "latin1");
    const dict = dictStart >= 0 && kw - dictStart <= 4096 ? buf.toString("latin1", dictStart, kw) : "";
    let start = at;
    if (buf[start] === 0x0d) start++;
    if (buf[start] === 0x0a) start++;
    const end = buf.indexOf("endstream", start, "latin1");
    if (end < 0) return { ok: true };
    at = end + 9;
    if (/\/LZWDecode\b|\/LZW\b/.test(dict)) return { ok: false, reason: "filter" };
    // Only a stream whose FIRST filter is Flate can be measured here (the rest go to the sandbox).
    const first = dict.match(/\/Filter\s*(?:\[\s*)?\/(\w+)/)?.[1];
    if (first !== "FlateDecode" && first !== "Fl") continue;
    try {
      budget -= inflateSync(buf.subarray(start, end), { maxOutputLength: budget + 1 }).length;
    } catch (err) {
      // Past the cap: zlib stops with ERR_BUFFER_TOO_LARGE. A damaged stream is pdf.js's to judge.
      if ((err as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength|buffer too large/i.test((err as Error).message)) return { ok: false, reason: "inflate" };
      continue;
    }
    if (budget < 0) return { ok: false, reason: "inflate" };
  }
}
