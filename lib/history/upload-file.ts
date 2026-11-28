import "server-only";
import mammoth from "mammoth";
import { extractText, getDocumentProxy } from "unpdf";
import { splitProtocols, type SplitResult } from "./doc-text";

// "Läs in gamla protokoll" from files (0072): an admin uploads old minutes as PDF, Word (.docx)
// or text, up to MAX_UPLOAD_FILES at a time and MAX_UPLOAD_BYTES each. Every file is treated as
// hostile: its type comes from its bytes (never its name or the browser's word), a .docx is a
// zip whose directory is read first (entries, sizes, the main part) before any library inflates
// it, a PDF is read by pdf.js with scripting and eval off, a text file must be text. Nothing is
// ever executed, rendered or served. Only the extracted text goes on (to the same split and the
// same extraction as a Drive import); the text and the file name are never logged.

/** The private bucket (0072): `<org>/<uuid>.<ext>`, the org's admins only. */
export const PROTOCOL_UPLOADS = "protocol-uploads";
export const MAX_UPLOAD_FILES = 20;
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** A .docx whose parts inflate past this is refused (a zip bomb), as is one with too many parts. */
const MAX_DOCX_INFLATED = 60 * 1024 * 1024;
const MAX_DOCX_ENTRIES = 2000;
/** PDF pages read (a protocol is a few pages; a year of them a few hundred). */
const MAX_PDF_PAGES = 500;
/** Text kept from one file (the split refuses more than 60 meetings anyway). */
const MAX_FILE_CHARS = 2_000_000;

export type UploadKind = "pdf" | "docx" | "txt";
export const UPLOAD_EXTS: readonly UploadKind[] = ["pdf", "docx", "txt"];
export const UPLOAD_MIME: Record<UploadKind, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
};

/** The kind a file name claims (its extension), or null: only these three are accepted. */
export function claimedKind(name: string): UploadKind | null {
  const ext = name.toLowerCase().match(/\.([a-z]+)$/)?.[1];
  return ext === "pdf" || ext === "docx" || ext === "txt" ? ext : null;
}

/** The storage object name for an upload: `<org>/<uuid>.<ext>` (0072's policy checks the same shape). */
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export function uploadPathOk(path: unknown, orgId: string): path is string {
  return typeof path === "string" && new RegExp(`^${UUID}/${UUID}\\.(pdf|docx|txt)$`).test(path) && path.startsWith(`${orgId}/`);
}
export const kindOfPath = (path: string): UploadKind => path.slice(path.lastIndexOf(".") + 1) as UploadKind;

export type Sniffed = { ok: true; kind: UploadKind } | { ok: false; reason: "type" | "size" | "empty" };

/**
 * What the bytes are. A PDF starts with `%PDF-`; a .docx is a zip (`PK\3\4`) whose central
 * directory lists `word/document.xml` and inflates to a sane size; a text file has no NUL bytes
 * and no other control characters but tab and line breaks. The kind must be the one the name
 * claimed (a renamed file is refused, not guessed at).
 */
export function sniff(bytes: Uint8Array, claimed: UploadKind): Sniffed {
  if (bytes.length === 0) return { ok: false, reason: "empty" };
  if (bytes.length > MAX_UPLOAD_BYTES) return { ok: false, reason: "size" };
  const head = (n: number) => String.fromCharCode(...bytes.subarray(0, n));
  let kind: UploadKind | null = null;
  if (head(5) === "%PDF-") kind = "pdf";
  else if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) kind = docxDirectoryOk(bytes) ? "docx" : null;
  else if (looksLikeText(bytes)) kind = "txt";
  return kind && kind === claimed ? { ok: true, kind } : { ok: false, reason: "type" };
}

function looksLikeText(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0) return false;
    if ((b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c) || b === 0x7f) return false;
  }
  return true;
}

/**
 * The zip's central directory (from its end record): at most MAX_DOCX_ENTRIES entries, their
 * uncompressed sizes summing to at most MAX_DOCX_INFLATED, and `word/document.xml` among them.
 * Malformed: false.
 */
export function docxDirectoryOk(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // End of central directory: signature 0x06054b50, within the last 64 KiB + 22 bytes.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return false;
  const entries = view.getUint16(eocd + 10, true);
  const dirSize = view.getUint32(eocd + 12, true);
  const dirOffset = view.getUint32(eocd + 16, true);
  if (entries === 0xffff || dirOffset === 0xffffffff || entries > MAX_DOCX_ENTRIES || dirOffset + dirSize > bytes.length) return false;
  let at = dirOffset;
  let inflated = 0;
  let main = false;
  for (let n = 0; n < entries; n++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) return false;
    const size = view.getUint32(at + 24, true);
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    if (size === 0xffffffff) return false; // zip64: never needed for minutes
    inflated += size;
    if (inflated > MAX_DOCX_INFLATED) return false;
    const name = String.fromCharCode(...bytes.subarray(at + 46, at + 46 + nameLen));
    if (name === "word/document.xml") main = true;
    at += 46 + nameLen + extraLen + commentLen;
  }
  return main;
}

/** UTF-8 (with or without a BOM); text that is not valid UTF-8 is read as Windows-1252 (old Swedish .txt). */
export function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    // Node's "windows-1252" decoder is Latin-1 for 0x80–0x9f: those bytes are mapped here.
    let out = "";
    for (const b of bytes) out += b >= 0x80 && b <= 0x9f ? (CP1252[b - 0x80] ?? "") : String.fromCharCode(b);
    return out;
  }
}

const CP1252 = ["€", "", "‚", "ƒ", "„", "…", "†", "‡", "ˆ", "‰", "Š", "‹", "Œ", "", "Ž", "", "", "‘", "’", "“", "”", "•", "–", "—", "˜", "™", "š", "›", "œ", "", "ž", "Ÿ"];

/** The file's text (sniffed first by the caller). Throws on a file the library can't read. */
export async function extractUploadText(bytes: Uint8Array, kind: UploadKind): Promise<string> {
  let text: string;
  if (kind === "txt") text = decodeText(bytes);
  else if (kind === "docx") text = (await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value;
  else {
    // pdf.js (unpdf's serverless build): text only. Nothing in the file runs (pdf.js never runs a
    // PDF's scripts outside a viewer's sandbox), no XFA forms, no fonts or system fonts loaded.
    const pdf = await getDocumentProxy(new Uint8Array(bytes), { enableXfa: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false });
    try {
      if (pdf.numPages > MAX_PDF_PAGES) throw new Error("too many pages");
      const out = await extractText(pdf, { mergePages: false });
      text = (out.text as string[]).join("\n\n");
    } finally {
      await pdf.cleanup().catch(() => undefined);
    }
  }
  return text
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_FILE_CHARS);
}

/** The file's title for the extraction: its name without the extension, tidied (never logged). */
export function uploadTitle(name: string): string {
  return (
    name
      .replace(/\.[a-z0-9]+$/i, "")
      .replace(/[\u0000-\u001f]+/g, " ")
      .replace(/[_]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120) || "Protokoll"
  );
}

/** The text split into meetings exactly as a Drive Doc is (one tab; `referenceDate`: the file's last change). */
export function splitUpload(title: string, text: string, referenceDate?: string): SplitResult {
  return splitProtocols(title, [{ title: "", text }], { referenceDate });
}
