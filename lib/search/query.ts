// Sök på Hem (0101): the pure half of searching the user's own meetings. The words sent to
// search_meetings(), the snippets it returns (ts_headline with private-use markers, never HTML)
// split into plain text and marked runs, and where each hit links. No imports from the server:
// safe in a client component.

import { formatSaidAt } from "@/lib/notes/sources";

/** The highlight markers search_meetings() puts around a matched word (U+E000 … U+E001). */
export const MARK_START = "";
export const MARK_END = "";

/** Fråga: questions a user may ask per UTC day. */
export const ASK_DAILY_LIMIT = 50;

export const MAX_TERMS = 8;
export const MIN_TERM = 2;
export const MAX_TERM = 40;
/** A search longer than this is cut (a pasted paragraph is not a search). */
export const MAX_QUERY = 200;

/**
 * The words of a search, as search_meetings() takes them: letters and digits only (so never
 * tsquery syntax), lower case, NFC, each once, 2–40 characters, at most 8. The database
 * sanitises them again and drops stopwords.
 */
export function searchTerms(input: string): string[] {
  const words = (input ?? "").slice(0, MAX_QUERY).normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const out: string[] = [];
  for (const w of words) {
    if (w.length < MIN_TERM || w.length > MAX_TERM || out.includes(w)) continue;
    out.push(w);
    if (out.length === MAX_TERMS) break;
  }
  return out;
}

export type SnippetPart = { text: string; mark: boolean };

/**
 * A headline split into runs: `mark` where the database marked a match. Markers never nest; an
 * unclosed one marks to the end, a stray end marker is dropped. Whitespace is collapsed. The
 * text is never HTML: React renders each run as text.
 */
export function snippetParts(headline: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  let mark = false;
  let buf = "";
  const flush = () => {
    if (!buf) return;
    const last = parts[parts.length - 1];
    if (last && last.mark === mark) last.text += buf;
    else parts.push({ text: buf, mark });
    buf = "";
  };
  for (const ch of (headline ?? "").replace(/\s+/g, " ").trim()) {
    if (ch === MARK_START) {
      if (!mark) {
        flush();
        mark = true;
      }
    } else if (ch === MARK_END) {
      if (mark) {
        flush();
        mark = false;
      }
    } else buf += ch;
  }
  flush();
  return parts;
}

/** The headline as plain text (the markers removed): what Ask sends Claude and MCP returns. */
export function snippetText(headline: string): string {
  return snippetParts(headline)
    .map((p) => p.text)
    .join("");
}

export type HitSource = "title" | "decision" | "task" | "note" | "summary" | "transcript" | "import";

export interface SearchHit {
  source: HitSource;
  /** The headline, with markers. */
  text: string;
  /** A note row's id (decision, task, note): its moment opens on the meeting page. */
  itemId: string | null;
  /** Meeting time in ms: a note row's said_at_ms or a transcript line's start. */
  atMs: number | null;
  /** The speaker of a transcript line. */
  who: string | null;
  rank: number;
}

export interface SearchResult {
  kind: "meeting" | "import";
  id: string;
  orgId: string;
  orgName: string;
  orgKind: "forening" | "foretag" | "privat" | "annat";
  contextId: string | null;
  contextName: string | null;
  title: string | null;
  startedAt: string;
  score: number;
  hits: SearchHit[];
}

const SOURCES = new Set<HitSource>(["title", "decision", "task", "note", "summary", "transcript", "import"]);
const KINDS = new Set(["forening", "foretag", "privat", "annat"]);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);

/** search_meetings() rows as results; a malformed row or hit is skipped, never guessed. */
export function toResults(rows: unknown): SearchResult[] {
  if (!Array.isArray(rows)) return [];
  const out: SearchResult[] = [];
  for (const raw of rows) {
    const r = raw as Record<string, unknown>;
    const kind = r.kind === "meeting" || r.kind === "import" ? r.kind : null;
    const id = str(r.id);
    const orgId = str(r.org_id);
    const startedAt = str(r.started_at);
    if (!kind || !id || !orgId || !startedAt) continue;
    const hits: SearchHit[] = [];
    for (const h of Array.isArray(r.hits) ? (r.hits as Record<string, unknown>[]) : []) {
      const source = h?.source as HitSource;
      const text = str(h?.text);
      if (!SOURCES.has(source) || !text) continue;
      hits.push({ source, text, itemId: str(h.item_id), atMs: num(h.at_ms), who: str(h.who), rank: num(h.rank) ?? 0 });
    }
    out.push({
      kind,
      id,
      orgId,
      orgName: str(r.org_name) ?? "",
      orgKind: (KINDS.has(r.org_kind as string) ? r.org_kind : "forening") as SearchResult["orgKind"],
      contextId: str(r.context_id),
      contextName: str(r.context_name),
      title: str(r.title),
      startedAt,
      score: num(r.score) ?? 0,
      hits,
    });
  }
  return out;
}

/** Where a result opens: the meeting page (Privat or org), or the org's Översikt for an import. */
export function resultHref(r: Pick<SearchResult, "kind" | "id" | "orgId" | "orgKind">): string {
  if (r.kind === "import") return `/orgs/${r.orgId}?flik=oversikt`;
  return r.orgKind === "privat" ? `/privat/mote/${r.id}` : `/orgs/${r.orgId}/mote/${r.id}`;
}

/**
 * Where a hit opens: a decision or task with a known moment opens its "Visa var det sades" sheet
 * on the org meeting page (`?moment=<item id>`), a transcript line the same sheet at that line
 * (`?at=<ms>`); everything else (a Privat recording: no sheet there) opens the meeting.
 */
export function hitHref(r: Pick<SearchResult, "kind" | "id" | "orgId" | "orgKind">, h: Pick<SearchHit, "source" | "itemId" | "atMs">): string {
  const base = resultHref(r);
  if (r.kind === "meeting" && r.orgKind !== "privat" && h.itemId && h.atMs !== null && (h.source === "decision" || h.source === "task" || h.source === "note")) {
    return `${base}?moment=${encodeURIComponent(h.itemId)}`;
  }
  // A transcript line in an org meeting opens the transcript there (0101 transcript_lines_at).
  if (r.kind === "meeting" && r.orgKind !== "privat" && h.source === "transcript" && h.atMs !== null) {
    return `${base}?at=${Math.max(0, Math.round(h.atMs))}`;
  }
  return base;
}

/** "41:52" for a hit with a time, else null. */
export function hitTime(h: Pick<SearchHit, "atMs">): string | null {
  return h.atMs === null ? null : formatSaidAt(h.atMs);
}

/** The flat list of the best snippets across results (for Ask), best first, at most `max`. */
export function topSnippets(results: SearchResult[], max: number): { result: SearchResult; hit: SearchHit }[] {
  // A hit weighs its meeting's score (rank and recency) by how good it is next to the meeting's best.
  const all = results.flatMap((result) => {
    const best = Math.max(...result.hits.map((h) => h.rank), 1e-6);
    return result.hits.map((hit) => ({ result, hit, score: result.score * (Math.max(hit.rank, 0) / best) }));
  });
  return all
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map(({ result, hit }) => ({ result, hit }));
}

/** "26 nov" (this year) or "26 nov 2025", Stockholm time: a result's day. */
export function searchDay(iso: string, locale: "sv" | "en" = "sv", now: Date = new Date()): string {
  const tz = "Europe/Stockholm";
  const date = new Date(iso);
  const year = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: tz, year: "numeric" });
  return date
    .toLocaleDateString(locale === "en" ? "en-GB" : "sv-SE", { timeZone: tz, day: "numeric", month: "short", ...(year(date) === year(now) ? {} : { year: "numeric" }) })
    .replace(/\./g, "");
}
