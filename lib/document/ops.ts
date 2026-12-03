import type { LineKind } from "./model";

/** lib/docs/notes.ts `clean` (kept here so the client bundle never pulls in the Docs writer). */
function clean(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
}

// One edit a person makes to a line of the meeting's document (PR A): the request body of
// PATCH /api/meetings/<id>/lines and what the document component sends. Pure.

export type LineOp =
  /** New words for a line. */
  | { op: "text"; id: string; text: string }
  /**
   * A new line under an agenda item (`ag-<n>`), in the notes ("notes") or the tasks section ("tasks").
   * `id`: chosen by the page (newLineId's shape), so a retry of the same add is the same line, never a second one.
   */
  | { op: "add"; anchor: string; kind: LineKind; text: string; id?: string }
  /** Tick (or untick) a task. */
  | { op: "done"; id: string; done: boolean }
  /** A task's owner: a person of the org, or none. */
  | { op: "owner"; id: string; personId: string | null }
  /** A task's due date (YYYY-MM-DD), or none. */
  | { op: "due"; id: string; date: string | null }
  | { op: "delete"; id: string };

export type LineOpError = "not_found" | "bad_request" | "doc_failed" | "doc_line_not_ours" | "not_editable" | "forbidden";
export type EditResult = { ok: true; id?: string } | { ok: false; error: LineOpError | "failed" };

/** Longest line a person may write (a line, not a document). */
export const MAX_LINE = 500;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const ANCHOR = /^(?:ag-\d{1,4}|notes|tasks)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** A line id the page may choose: "p" + 12 hex (lib/document/apply.ts newLineId). */
export const NEW_LINE_ID = /^p[0-9a-f]{12}$/;

/** A fresh id for a line a person adds: never the engine's (`n<k>`), a carried task's (`c…`) or a copy (`…-t`). */
export function newLineId(): string {
  return `p${globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

/** The cleaned text, or null when empty or too long. */
export function lineText(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = clean(v);
  return t && t.length <= MAX_LINE ? t : null;
}

function validDate(v: string): boolean {
  if (!DATE.test(v)) return false;
  const d = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/** A request body as one op, or null. */
export function parseLineOp(body: unknown): LineOp | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const id = typeof b.id === "string" && ID.test(b.id) ? b.id : null;
  switch (b.op) {
    case "text": {
      const text = lineText(b.text);
      return id && text ? { op: "text", id, text } : null;
    }
    case "add": {
      const text = lineText(b.text);
      const anchor = typeof b.anchor === "string" && ANCHOR.test(b.anchor) ? b.anchor : null;
      const kind = b.kind === "fact" || b.kind === "decision" || b.kind === "task" ? b.kind : null;
      if (!text || !anchor || !kind) return null;
      // The tasks section holds tasks only.
      if (anchor === "tasks" && kind !== "task") return null;
      if (b.id !== undefined && !(typeof b.id === "string" && NEW_LINE_ID.test(b.id))) return null;
      return { op: "add", anchor, kind, text, ...(typeof b.id === "string" ? { id: b.id } : {}) };
    }
    case "done":
      return id && typeof b.done === "boolean" ? { op: "done", id, done: b.done } : null;
    case "owner":
      return id && (b.personId === null || (typeof b.personId === "string" && UUID.test(b.personId))) ? { op: "owner", id, personId: b.personId as string | null } : null;
    case "due":
      return id && (b.date === null || (typeof b.date === "string" && validDate(b.date))) ? { op: "due", id, date: b.date as string | null } : null;
    case "delete":
      return id ? { op: "delete", id } : null;
    default:
      return null;
  }
}

/** "5 dec" for a picked due date: the words stored as `due` (the Doc writes "(5 dec)"). */
export function shortDue(date: string, locale: "sv" | "en" = "sv"): string {
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { day: "numeric", month: "short", timeZone: "UTC" })
    .format(new Date(`${date}T12:00:00Z`))
    .replace(".", "");
}
