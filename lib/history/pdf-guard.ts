import { constants, inflateRawSync, inflateSync } from "node:zlib";

// A PDF's compressed streams, measured before pdf.js reads it (security review of #118, round 2):
// pdf.js inflates content streams without a bound, so a 1 MB file could ask for gigabytes.
// Nothing here parses a dictionary (a nested /DecodeParms, an indirect /Filter 9 0 R or a fake
// "endstream" inside the data could hide a stream from a parser): at EVERY "stream" keyword, the
// bytes after it are inflated as far as they go, to the end of the file if need be, with zlib's own
// output cap set to what is left of one budget for the whole file. Inflate stops where the
// deflate data ends, so nothing in the data can end the measurement early. Errors (data that isn't
// deflate) are ignored; output past the budget refuses the file. LZW (another unbounded expander)
// and hex-escaped letters in names (how a filter name would be disguised) are refused outright.
// Linear in the file's size times the stream count, capped by the budget.

/** Everything a protocol's streams may inflate to, together. */
export const MAX_PDF_INFLATED = 50 * 1024 * 1024;
/** Streams looked at (a protocol has tens; a hostile file may claim millions). */
const MAX_STREAMS = 5_000;

export type PdfGuard = { ok: true } | { ok: false; reason: "inflate" | "filter" | "streams" };

const tooLarge = (err: unknown) => {
  const e = err as { code?: string; message?: string };
  return e?.code === "ERR_BUFFER_TOO_LARGE" || /maxOutputLength|buffer too large|Cannot create a Buffer larger/i.test(String(e?.message ?? ""));
};

/** How much `data` inflates to (zlib, then raw deflate), at most `cap + 1`; 0 when it isn't deflate. */
function inflatedSize(data: Buffer, cap: number): number {
  let best = 0;
  for (const inflate of [inflateSync, inflateRawSync]) {
    try {
      best = Math.max(best, inflate(data, { maxOutputLength: cap + 1, finishFlush: constants.Z_SYNC_FLUSH }).length);
    } catch (err) {
      if (tooLarge(err)) return cap + 1;
    }
    if (best > cap) return best;
  }
  return best;
}

export function pdfInflateOk(bytes: Uint8Array, cap = MAX_PDF_INFLATED): PdfGuard {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = buf.toString("latin1");
  if (/\/LZW/.test(text) || /\/[^\s/<>[\]()%]*#(?:4[1-9a-fA-F]|5[0-9aA]|6[1-9a-fA-F]|7[0-9aA])/.test(text)) return { ok: false, reason: "filter" };
  let budget = cap;
  let streams = 0;
  for (let at = text.indexOf("stream"); at >= 0; at = text.indexOf("stream", at + 6)) {
    // "endstream" ends one; it starts nothing.
    if (at >= 3 && text.startsWith("end", at - 3)) continue;
    let start = at + 6;
    if (buf[start] === 0x0d) start++;
    if (buf[start] === 0x0a) start++;
    else if (buf[start - 1] !== 0x0d) continue;
    if (++streams > MAX_STREAMS) return { ok: false, reason: "streams" };
    // To the end of the file: zlib stops at the end of the deflate data, whatever the file says.
    budget -= inflatedSize(buf.subarray(start), budget);
    if (budget < 0) return { ok: false, reason: "inflate" };
  }
  return { ok: true };
}
