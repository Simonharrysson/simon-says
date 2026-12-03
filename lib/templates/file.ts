import "server-only";
import mammoth from "mammoth";
import { docxDirectoryOk, extractUploadText, sniff, withTimeout } from "@/lib/history/upload-file";
import { htmlOutline, textOutline, type OutlineNode } from "./outline";

// The file an admin uploads as a template (spec 2026-12-02 §3): one old protocol, .docx, .pdf,
// .txt or .md, at most MAX_TEMPLATE_BYTES. Treated as hostile, the same way as "Läs in gamla
// protokoll" (lib/history/upload-file.ts), whose checks this reuses:
// - the type comes from the bytes, and must be the one the name claimed (a renamed file is refused);
// - a .docx is a zip whose directory is read and every entry inflated with a hard cap BEFORE
//   mammoth reads it (zip bombs, zip64, encryption refused); a .docm (macros) is not accepted, and
//   mammoth never runs anything: it maps the document's XML to plain HTML, images dropped unread;
// - a PDF is read by pdf.js with eval, XFA and font loading off, a page cap and a time limit;
// - a text file must be text (no NUL or control bytes).
// Parsing runs on the server only. The text is never logged or stored; only its outline goes on.

export type TemplateKind = "pdf" | "docx" | "txt" | "md";
export const TEMPLATE_KINDS: readonly TemplateKind[] = ["pdf", "docx", "txt", "md"];
/** 5 MB: one protocol, with room for a logo. The bucket (0093) has the same limit. */
export const MAX_TEMPLATE_BYTES = 5 * 1024 * 1024;
export const TEMPLATE_MIME: Record<TemplateKind, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  md: "text/markdown",
};
/** The private bucket (0093): `<org>/<template id>.<ext>`, the org's admins only. */
export const TEMPLATE_BUCKET = "format-templates";
/** A docx read takes at most this long (mammoth on a capped, checked zip). */
const DOCX_TIMEOUT_MS = 20_000;
/** Text read from one file: a protocol is a few pages. */
const MAX_TEXT = 400_000;

/** The kind a file name claims (its extension), or null: only these four. */
export function claimedTemplateKind(name: unknown): TemplateKind | null {
  if (typeof name !== "string") return null;
  const ext = name.toLowerCase().match(/\.([a-z]+)$/)?.[1];
  return ext === "pdf" || ext === "docx" || ext === "txt" || ext === "md" ? ext : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The storage key for a template's file, built from ids only (never a file name from the client):
 * `<org id>/<template id>.<kind>`. Null for anything that is not a lowercase uuid and a known kind,
 * so no "..", slash or other path piece can ever reach storage. 0093's policies check the same shape.
 */
export function templateKey(orgId: unknown, templateId: unknown, kind: unknown): string | null {
  if (typeof orgId !== "string" || typeof templateId !== "string" || !UUID.test(orgId) || !UUID.test(templateId)) return null;
  if (typeof kind !== "string" || !(TEMPLATE_KINDS as readonly string[]).includes(kind)) return null;
  return `${orgId}/${templateId}.${kind}`;
}

export type TemplateSniff = { ok: true; kind: TemplateKind } | { ok: false; reason: "type" | "size" | "empty" };

/** What the bytes are, checked against the claimed kind (Markdown is text that claims .md). */
export function sniffTemplate(bytes: Uint8Array, claimed: TemplateKind): TemplateSniff {
  if (bytes.length === 0) return { ok: false, reason: "empty" };
  if (bytes.length > MAX_TEMPLATE_BYTES) return { ok: false, reason: "size" };
  const r = sniff(bytes, claimed === "md" ? "txt" : claimed);
  return r.ok ? { ok: true, kind: claimed } : r;
}

/** The file's outline (sniffed first: call `sniffTemplate`). Throws on a file the library can't read. */
export async function templateOutline(bytes: Uint8Array, kind: TemplateKind): Promise<OutlineNode[]> {
  if (kind === "docx") {
    // Checked again here, so no caller can hand mammoth an unchecked zip.
    if (!docxDirectoryOk(bytes)) throw new Error("docx rejected");
    const res = await withTimeout(
      mammoth.convertToHtml(
        { buffer: Buffer.from(bytes) },
        // Images are never read or inlined: an empty src, the bytes untouched.
        { convertImage: mammoth.images.imgElement(async () => ({ src: "" })), ignoreEmptyParagraphs: true },
      ),
      DOCX_TIMEOUT_MS,
    );
    return htmlOutline(res.value.slice(0, MAX_TEXT * 4));
  }
  const text = (await extractUploadText(bytes, kind === "md" ? "txt" : kind)).slice(0, MAX_TEXT);
  return textOutline(text, { md: kind === "md" });
}
