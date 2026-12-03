import { normLabel } from "@/lib/agenda/scan";
import { DATE, hasName, INFO_FIELDS, linePrefix, looksLikeName, safeItemLabel, TYPED, type DocStructure } from "@/lib/formats/structure";

// An uploaded protocol (templates by upload, spec 2026-12-02 §3) as an outline, and the outline as
// the same STRUCTURE the learn step reads from Google Docs (lib/formats/structure.ts). Pure: the
// file is read and checked in lib/templates/file.ts; here only text. What leaves for the learn
// step follows structure.ts's privacy rules exactly: the title line (digits dropped), headings,
// info-field labels, short agenda labels (at most 8 words, no digit, not a name), short line
// prefixes, and counts. Never body text, table values or a label holding one of the org's names.

export type OutlineNode =
  | { type: "heading"; level: number; text: string }
  /** A list item (`ordered`: a numbered list) at a nesting depth (0 = top level). */
  | { type: "item"; depth: number; ordered: boolean; text: string }
  | { type: "row"; cells: string[] }
  | { type: "para"; text: string };

const MAX = 80;
const MAX_NODES = 5000;
/** A line is cut to this before any pattern runs on it (no regex ever sees a hostile 400 kB line). */
const MAX_LINE = 400;
const MAX_HEADINGS = 40;
const MAX_TABLE_LABELS = 12;
const MAX_ITEMS = 30;
const MAX_PREFIXES = 20;

const collapse = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();
const cut = (s: string) => collapse(s).slice(0, MAX).trim();
const words = (s: string) => collapse(s).split(" ").filter(Boolean);
const LABELISH = /^\p{L}[\p{L} &/-]*$/u;

const AGENDA_HEADING = /^(agenda|dagordning|föredragningslista)\b/i;
const TASKS_HEADING = /^(att göra|uppgifter|vad ska vi göra|åtgärder|actions?|action items|to ?do|tasks)\b/i;
/** Section words a plain-text protocol writes on a line of their own (a heading without styles). */
const KNOWN_SECTIONS = /^(agenda|dagordning|föredragningslista|närvarande|deltagare|beslut|anteckningar|övrigt|övriga frågor|att göra|uppgifter|åtgärder|underskrifter|justering|notes|attendees|decisions|actions|action items|to ?do|tasks)$/i;

// ---------------------------------------------------------------------------------------------
// HTML (mammoth's output for a .docx: h1–h6, p, ul/ol/li, table/tr/td/th, inline tags)

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * The outline of mammoth's HTML. Never rendered or evaluated: tags are only read as structure,
 * attributes ignored, text decoded. Tolerant of anything unexpected (unknown tags are inline).
 */
export function htmlOutline(html: string): OutlineNode[] {
  const out: OutlineNode[] = [];
  const lists: boolean[] = []; // open lists: ordered?
  let block: { type: "heading"; level: number } | { type: "item"; depth: number; ordered: boolean } | { type: "para" } | null = null;
  let text = "";
  let row: string[] | null = null;
  let cell: string | null = null;

  const flush = () => {
    const t = collapse(text.slice(0, MAX_LINE * 4)).slice(0, MAX_LINE);
    text = "";
    if (!block || !t) return;
    if (cell !== null) {
      cell = cell ? `${cell} ${t}` : t;
      return;
    }
    if (out.length >= MAX_NODES) return;
    if (block.type === "heading") out.push({ type: "heading", level: block.level, text: t });
    else if (block.type === "item") out.push({ type: "item", depth: block.depth, ordered: block.ordered, text: t });
    else out.push({ type: "para", text: t });
  };

  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>|([^<]+)/g;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[3] !== undefined) {
      text += decode(m[3]);
      continue;
    }
    const closing = m[1] === "/";
    const tag = m[2].toLowerCase();
    if (/^h[1-6]$/.test(tag)) {
      flush();
      block = closing ? null : { type: "heading", level: Number(tag[1]) };
    } else if (tag === "p") {
      // A paragraph inside a list item or a cell belongs to it.
      if (closing) {
        if (block?.type === "para") {
          flush();
          block = null;
        } else text += " ";
      } else if (!block || block.type === "para") {
        flush();
        block = { type: "para" };
      }
    } else if (tag === "ul" || tag === "ol") {
      flush();
      if (closing) lists.pop();
      else lists.push(tag === "ol");
      block = null;
    } else if (tag === "li") {
      flush();
      block = closing ? null : { type: "item", depth: Math.max(0, lists.length - 1), ordered: lists.at(-1) ?? false };
    } else if (tag === "tr") {
      flush();
      if (!closing) row = [];
      else if (row) {
        if (row.some(Boolean) && out.length < MAX_NODES) out.push({ type: "row", cells: row });
        row = null;
      }
    } else if (tag === "td" || tag === "th") {
      if (!closing) {
        flush();
        cell = "";
        block = { type: "para" };
      } else {
        flush();
        if (row && row.length < 20) row.push(collapse(cell ?? "").slice(0, MAX_LINE));
        cell = null;
        block = null;
      }
    } else if (tag === "br") {
      text += " ";
    }
  }
  flush();
  return out;
}

// ---------------------------------------------------------------------------------------------
// Text (.txt, .md, a PDF's text)

const MD_HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const BULLET = /^([-*+•–])\s+(.*)$/;
const NUMBERED = /^(\d+[.)]|§\s*\d+[.)]?)\s+(.*)$/;

/** Markdown emphasis and links dropped ("**Datum:**" → "Datum:", "[a](b)" → "a"). */
const plainMd = (s: string) =>
  s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|\*|`/g, "")
    // Emphasis underscores go; a signature blank ("________") stays.
    .replace(/(?<!_)__?(?!_)/g, "");

/**
 * The outline of a text: one node per line. `md`: Markdown headings, lists and tables are read
 * as such; in a plain text (or a PDF's text) a numbered or bulleted line is an item (indent ≥ 2
 * spaces: nested), a short known section word on its own line a heading. The first line of a
 * plain text, when short, is its title.
 */
export function textOutline(text: string, opts: { md: boolean }): OutlineNode[] {
  const out: OutlineNode[] = [];
  let first = true;
  for (const full of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (out.length >= MAX_NODES) break;
    const raw = full.slice(0, MAX_LINE);
    const indent = raw.match(/^[ \t]*/)![0].replace(/\t/g, "    ").length;
    const line = collapse(opts.md ? plainMd(raw) : raw);
    if (!line) continue;
    const depth = indent >= 2 ? 1 : 0;
    if (opts.md) {
      const h = raw.trim().match(MD_HEADING);
      if (h) {
        out.push({ type: "heading", level: h[1].length, text: collapse(plainMd(h[2])) });
        first = false;
        continue;
      }
      if (/^\|.*\|$/.test(raw.trim())) {
        const cells = raw.trim().slice(1, -1).split("|").map((c) => collapse(plainMd(c)));
        // The |---|---| line under a header row.
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c) || c === "")) out.push({ type: "row", cells });
        first = false;
        continue;
      }
    }
    const n = line.match(NUMBERED);
    const b = line.match(BULLET);
    if (n && n[2]) out.push({ type: "item", depth, ordered: true, text: line });
    else if (b && b[2]) out.push({ type: "item", depth, ordered: false, text: b[2] });
    else if (!opts.md && first && words(line).length <= 8 && !/[.!?]$/.test(line)) out.push({ type: "heading", level: 1, text: line });
    else if (!opts.md && isSectionLine(line)) out.push({ type: "heading", level: 2, text: line.replace(/:\s*$/, "") });
    else out.push({ type: "para", text: line });
    first = false;
  }
  return out;
}

/** "Dagordning", "Att göra:", "Närvarande" on a line of their own: a heading in a plain text. */
function isSectionLine(line: string): boolean {
  const l = line.replace(/:\s*$/, "").trim();
  return KNOWN_SECTIONS.test(l) || (line.endsWith(":") && words(l).length <= 4 && LABELISH.test(l) && TASKS_HEADING.test(l));
}

// ---------------------------------------------------------------------------------------------
// Structure

/**
 * Words of a protocol's standing structure (sv and en): formalities, follow-up, reports, the
 * catch-all, sections. One uploaded protocol can't show what recurs, so only items and headings
 * that name such a part leave the file (security review of #118); one-off topics ("Padelturneringen
 * i april") never do. Matched on whole word starts.
 */
const STANDING =
  /(?:^|[\s/(-])(öppna|öppnande|avsluta|avslutande|val\b|justera|justering|dagordning|föredragningslista|godkänn|föregående|förra|uppföljning|uppgifter|att göra|rapport|ekonomi|kassa|budget|information|meddelanden|skrivelser|inkomna|medlem|beslut|övrig|nästa möte|kommande möte|närvar|deltagare|protokoll|ordförande|sekreterare|kassör|styrelse|verksamhet|stadga|motion|revision|ansvarsfrihet|anteckningar|underskrift|signatur|åtgärd|opening|closing|close|approv|agenda|minutes|previous|follow|report|financ|treasur|other business|aob|next meeting|actions?\b|action items|decisions?\b|attend|chair|secretary|notes|to ?do|tasks|signature)/i;
export const isStanding = (label: string) => STANDING.test(` ${collapse(label).toLowerCase()}`);

const strip = (s: string) => collapse(s.replace(TYPED, "")).replace(/[\s:]+$/, "");
const textOf = (n: OutlineNode) => (n.type === "row" ? n.cells.join(" ") : n.text);

/** The title: digits (a date, a number) and the dashes around them dropped, ≤ 8 words, no name. */
function titleOf(nodes: OutlineNode[], names: Set<string>): { title: string | null; at: number } {
  const at = nodes.findIndex((n) => n.type !== "row");
  const n = nodes[at];
  if (!n || (n.type !== "heading" && n.type !== "para")) return { title: null, at: -1 };
  const t = collapse(
    n.text
      .split(" ")
      .filter((w) => !/\d/.test(w))
      .join(" "),
  ).replace(/^[\s–—:,-]+|[\s–—:,-]+$/g, "");
  // As docStructure's title (lib/formats/structure.ts): short like a title, no name of the org's people.
  if (!t || words(t).length > 8 || hasName(t, names)) return { title: null, at: n.type === "heading" ? at : -1 };
  return { title: cut(t), at };
}

/** A label from "Datum: 3 mars" or a table's first cell, when it is a known info field. */
function infoLabel(s: string): string | null {
  const label = collapse(s).replace(/[\s:]+$/, "");
  return label && INFO_FIELDS.has(normLabel(label)) ? cut(label) : null;
}

/**
 * The outline's structure for the learn step (one file, so nothing to compare across files). Items:
 * top-level numbered list items and lines or headings typed "§1 …" / "1. …"; when there are none,
 * the top-level bullets under an agenda heading. A label that comes back (the agenda list, then the
 * same item as a section) counts once, its lines added up.
 */
export function outlineStructure(nodes: OutlineNode[], opts: { names?: Set<string> } = {}): DocStructure {
  const names = opts.names ?? new Set<string>();
  const { title, at: titleAt } = titleOf(nodes, names);

  const headings = nodes
    .flatMap((n, i) => (n.type === "heading" && i !== titleAt ? [n] : []))
    .filter((h) => !TYPED.test(h.text) && !hasName(h.text, names) && !looksLikeName(h.text) && !/\d/.test(h.text) && isStanding(h.text))
    .slice(0, MAX_HEADINGS)
    .map((h) => ({ level: h.level, text: cut(h.text.replace(/[\s:]+$/, "")) }));

  // Info labels: 2-column rows holding a known field, and "Datum: …" lines before the first item.
  const tableLabels: string[] = [];
  const addLabel = (l: string | null) => {
    if (l && !looksLikeName(l) && !hasName(l, names) && !tableLabels.includes(l) && tableLabels.length < MAX_TABLE_LABELS) tableLabels.push(l);
  };
  const rows = nodes.filter((n): n is Extract<OutlineNode, { type: "row" }> => n.type === "row" && n.cells.length === 2);
  if (rows.some((r) => infoLabel(r.cells[0]))) {
    for (const r of rows) {
      const label = collapse(r.cells[0]).replace(/[\s:]+$/, "");
      if (label && words(label).length <= 4 && !/\d/.test(label) && LABELISH.test(label)) addLabel(cut(label));
    }
  }
  const firstItem = nodes.findIndex((n) => n.type === "item" || (n.type !== "row" && TYPED.test(n.text)));
  for (const n of nodes.slice(0, firstItem < 0 ? nodes.length : firstItem)) {
    if (n.type !== "para") continue;
    const i = n.text.indexOf(":");
    if (i > 0) addLabel(infoLabel(n.text.slice(0, i)));
  }

  // Items, in order.
  type Item = { label: string; numbering: "numbered" | "paragraph" | "none"; lines: number };
  const candidates: { at: number; label: string; numbering: Item["numbering"] }[] = [];
  nodes.forEach((n, at) => {
    if (n.type === "row") return;
    const typed = TYPED.test(n.text);
    const numbering = /^§/.test(n.text) ? "paragraph" : typed ? "numbered" : n.type === "item" && n.ordered ? "numbered" : "none";
    if ((n.type === "item" && n.depth === 0 && (n.ordered || typed)) || (n.type !== "item" && typed)) candidates.push({ at, label: strip(n.text), numbering });
  });
  if (candidates.length === 0) {
    const agenda = nodes.findIndex((n) => n.type === "heading" && AGENDA_HEADING.test(n.text));
    if (agenda >= 0) {
      for (let at = agenda + 1; at < nodes.length; at++) {
        const n = nodes[at];
        if (n.type === "heading") break;
        if (n.type === "item" && n.depth === 0) candidates.push({ at, label: strip(n.text), numbering: "none" });
      }
    }
  }
  const items: Item[] = [];
  candidates.forEach((c, i) => {
    const end = candidates[i + 1]?.at ?? nodes.length;
    let lines = 0;
    for (let at = c.at + 1; at < end; at++) {
      if (nodes[at].type === "heading") break;
      lines++;
    }
    if (!safeItemLabel(c.label, names) || words(c.label).length === 0 || !isStanding(c.label)) return;
    const same = items.find((x) => normLabel(x.label) === normLabel(c.label));
    if (same) same.lines += lines;
    else if (items.length < MAX_ITEMS) items.push({ label: cut(c.label), numbering: c.numbering, lines });
  });
  const paragraph = items.filter((i) => i.numbering === "paragraph").length;
  const numbered = items.filter((i) => i.numbering === "numbered").length;
  const numbering = paragraph === 0 && numbered === 0 ? "none" : paragraph > numbered ? "paragraph" : "numbered";

  const prefixCounts = new Map<string, number>();
  for (const n of nodes) {
    if (n.type === "row" || n.type === "heading") continue;
    const prefix = linePrefix(n.text);
    if (prefix && !hasName(prefix, names)) prefixCounts.set(prefix, (prefixCounts.get(prefix) ?? 0) + 1);
  }
  const linePrefixes = [...prefixCounts]
    .map(([prefix, count]) => ({ prefix, count }))
    .sort((a, b) => b.count - a.count || (a.prefix < b.prefix ? -1 : 1))
    .slice(0, MAX_PREFIXES);

  // Task lines: everything under a tasks heading, up to the next heading.
  const taskLines = { total: 0, withDate: 0, withOwner: 0 };
  const tasksAt = nodes.findIndex((n) => n.type === "heading" && TASKS_HEADING.test(n.text));
  if (tasksAt >= 0) {
    for (let at = tasksAt + 1; at < nodes.length; at++) {
      const n = nodes[at];
      if (n.type === "heading") break;
      const line = textOf(n);
      taskLines.total++;
      if (DATE.test(line)) taskLines.withDate++;
      if (linePrefix(line)) taskLines.withOwner++;
    }
  }

  return {
    title,
    headings,
    tableLabels,
    topItems: items.map((i) => i.label),
    nestedCounts: items.map((i) => i.lines),
    numbering,
    linePrefixes,
    taskLines,
  };
}

// ---------------------------------------------------------------------------------------------
// Fixed text (Simon, 2026-12-03: "the uploaded document IS the template")

/** A line that reads as the org's standing wording, not a meeting's content. */
const BOILERPLATE =
  /protokoll|justera|underskrift|signatur|ordförande|sekreterare|ort och datum|mötet (?:öppnades|avslutades|förklarades)|stadg|ordinarie|föreningens|styrelsens|bilaga|minutes|signed|chair|secretary|approved by/i;
/** A signature line: a role and a blank ("Justerare: ________", "Ordförande ..........."). */
const SIGNATURE = /^([\p{L}][\p{L} &/-]{0,40}?)\s*:?\s*(?:_{3,}|\.{5,}|…{2,})\s*$/u;
const MAX_FIXED = 6;
const MAX_FIXED_LEN = 300;

export interface FixedText {
  /** Standing lines under the title, before the info fields and the agenda. */
  intro: string[];
  /** Standing lines at the end (after the last item), before the signatures. */
  outro: string[];
  /** Signature roles ("Justerare"), from lines that end in a blank or a member's name. */
  signatures: string[];
}

/**
 * The file's fixed text, kept as the org wrote it and written into every meeting: the standing
 * lines under the title and at the end, and the signature lines. Found here, without Claude (the
 * learn step never sees any of it), and shown to the admin before the template is saved. A line
 * is kept only when it reads as standing wording (BOILERPLATE) and holds nothing that changes per
 * meeting or names someone: no digit (dates, times, numbers), no name of the org's people, no
 * "Label: Name Surname". Everything else in the file is the variable part.
 */
export function outlineFixedText(nodes: OutlineNode[], opts: { names?: Set<string> } = {}): FixedText {
  const names = opts.names ?? new Set<string>();
  const { at: titleAt } = titleOf(nodes, names);
  const keep = (text: string) =>
    text.length <= MAX_FIXED_LEN && !/\d/.test(text) && !hasName(text, names) && !TYPED.test(text) && BOILERPLATE.test(text) && !/:\s*$/.test(text) && !linePrefix(text) && !nameAfterColon(text);

  // Intro: paragraphs right under the title, up to the first table, list, item or heading.
  const intro: string[] = [];
  for (let at = titleAt + 1; at < nodes.length; at++) {
    const n = nodes[at];
    if (n.type !== "para" || TYPED.test(n.text)) break;
    const label = n.text.includes(":") ? infoLabel(n.text.slice(0, n.text.indexOf(":"))) : null;
    if (!label && keep(n.text) && intro.length < MAX_FIXED) intro.push(n.text);
  }

  // Outro and signatures: the trailing paragraphs after the last item (or the last heading).
  const lastItem = nodes.reduce((last, n, i) => (n.type === "item" || n.type === "heading" || (n.type !== "row" && TYPED.test(n.text)) ? i : last), -1);
  const outro: string[] = [];
  const signatures: string[] = [];
  for (let at = Math.max(lastItem + 1, titleAt + 1); at < nodes.length; at++) {
    const n = nodes[at];
    if (n.type !== "para") continue;
    const role = signatureRole(n.text, names);
    if (role) {
      if (!signatures.includes(role) && signatures.length < 8) signatures.push(role);
    } else if (keep(n.text) && outro.length < MAX_FIXED) outro.push(n.text);
  }
  // A signatures section under its own heading ("Underskrifter" then "Justerare: ____").
  for (const n of nodes) {
    if (n.type !== "para") continue;
    const role = signatureRole(n.text, names);
    if (role && SIGNATURE.test(n.text) && !signatures.includes(role) && signatures.length < 8) signatures.push(role);
  }
  return { intro, outro, signatures };
}

/** "Vid protokollet: Elin Berglund": a label followed by a person's name. */
function nameAfterColon(text: string): boolean {
  const i = text.indexOf(":");
  return i > 0 && looksLikeName(text.slice(i + 1).trim());
}

/** The role of a signature line ("Justerare: ____", "Vid protokollet: Elin Berglund"), or null. */
function signatureRole(text: string, names: Set<string>): string | null {
  const blank = text.match(SIGNATURE);
  const named = !blank && nameAfterColon(text) ? text.slice(0, text.indexOf(":")) : null;
  const role = collapse(blank?.[1] ?? named ?? "").replace(/[\s:]+$/, "");
  if (!role || words(role).length > 4 || /\d/.test(role) || !LABELISH.test(role) || hasName(role, names) || looksLikeName(role) && words(role).length > 1 && !BOILERPLATE.test(role)) return null;
  return cut(role);
}
