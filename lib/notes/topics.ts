import type { NoteItemRow } from "@/lib/db/types";

// Standard, topic-led (owner decision 2026-12-03: "Standard should be blank, like my own recorder:
// it just summarizes the talking points"). A Standard meeting's notes follow its talking points:
// one heading per topic as the meeting goes, under it ≤ 3 short facts, then ✓ decisions, then
// ☐ tasks, and "Att göra" at the end with every task collected.
//
// The structural model is the format layout's: a topic is an agenda-style key `ag-<n>` (numbered
// in the order the meeting reached it), every fact, decision and task carries its topic in
// `note_items.anchor`, and the tasks-section copies (`<id>-t`, anchor "tasks") fill "Att göra".
// So the in-app document (PR #114, lib/document/model.ts `buildDocument`) groups a topic meeting
// exactly as an agenda meeting, from `meetings.agenda_outline` ([{ key, label, role: "topic" }],
// written by the tick: `topicOutline`). The Doc writer is lib/docs/topic-render.ts.
//
// The heading text lives in the Doc (a named range `ss-<meeting>-ag-<n>` over the heading, its key
// in `meetings.section_ranges`): the tick reads labels from there, so a person who renames a
// heading renames the topic. The last label seen is kept too (`section_ranges.topic_labels`), so a
// heading a person deleted is still known by name and never written again. Pure: no DB, no Google.

export interface Topic {
  /** `ag-<n>`. */
  key: string;
  label: string;
  /** Its heading was deleted from the Doc by a person: listed for numbering only, never used again. */
  gone?: boolean;
}

/**
 * `section_ranges[TOPIC_LABELS_KEY]`: { "ag-1": "Lokalen", … }, each topic's last label seen in the
 * Doc. Not a range (an object, and not an `ag-*` key): every range reader skips it.
 */
export const TOPIC_LABELS_KEY = "topic_labels";

/** The stored last labels (see TOPIC_LABELS_KEY); {} when none or malformed. */
export function storedTopicLabels(sectionRanges: Record<string, unknown> | null | undefined): Record<string, string> {
  const v = (sectionRanges ?? {})[TOPIC_LABELS_KEY];
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k, l]) => isTopicKey(k) && typeof l === "string" && l.trim())) as Record<string, string>;
}

/**
 * The labels to store after a render: `stored` updated with every live topic's label (written
 * this tick or read from the Doc). null when nothing changed (no write).
 */
export function nextTopicLabels(stored: Record<string, string>, topics: Topic[]): Record<string, string> | null {
  const out = { ...stored };
  let changed = false;
  for (const t of topics) {
    if (t.gone || !t.label.trim() || out[t.key] === t.label) continue;
    out[t.key] = t.label;
    changed = true;
  }
  return changed ? out : null;
}

/**
 * `section_ranges[APP_TOPICS_KEY] === true`: a Standard meeting whose document lives in Simon Says
 * (PR D, no Doc), or a Privat recording started since privat-topics: topic-led like a topic Doc,
 * its topics' labels kept in TOPIC_LABELS_KEY (there are no headings to read them from). Not a
 * range: every range reader skips it. Older Privat recordings have no flag and stay flat.
 */
export const APP_TOPICS_KEY = "app_topics";

/** A topic-led meeting without a Doc (see APP_TOPICS_KEY). */
export function isAppTopicMeeting(meeting: { doc_id?: string | null; layout?: string | null; section_ranges?: Record<string, unknown> | null }): boolean {
  return !meeting.doc_id && (meeting.layout ?? "v1") === "v1" && (meeting.section_ranges ?? {})[APP_TOPICS_KEY] === true;
}

/**
 * An app topic meeting's topics: the stored labels (the engine's, kept after each tick), and any
 * key only rows still carry (gone: its number stays taken). In key order.
 */
export function storedTopics(sectionRanges: Record<string, unknown> | null | undefined, rows: Pick<NoteItemRow, "anchor">[] = []): Topic[] {
  const labels = storedTopicLabels(sectionRanges);
  const out: Topic[] = Object.entries(labels).map(([key, label]) => ({ key, label }));
  for (const r of rows) if (isTopicKey(r.anchor) && !out.some((t) => t.key === r.anchor)) out.push({ key: r.anchor, label: "", gone: true });
  return out.sort((a, b) => keyNo(a.key) - keyNo(b.key));
}

/** One entry of `meetings.agenda_outline` (0091, PR #114's shape). */
export interface TopicOutlineItem {
  key: string;
  label: string;
  role: "topic";
}

export const TOPIC_KEY = /^ag-(\d+)$/;
export const isTopicKey = (k: string | null | undefined): k is string => typeof k === "string" && TOPIC_KEY.test(k);
const keyNo = (k: string) => Number(k.slice(3));

/** A heading is a short label: at most this many characters and words. */
export const TOPIC_MAX_CHARS = 60;
export const TOPIC_MAX_WORDS = 8;
/** The topic an item lands in when there is none yet and Claude named none (rare: the prompt asks for one). */
export const FALLBACK_TOPIC = "Övrigt";

/**
 * A topic label as it may be written as a heading: one line, no marks, quotes or markup, no final
 * full stop, at most TOPIC_MAX_WORDS words and TOPIC_MAX_CHARS characters. "" when nothing is left.
 * It is transcript-derived text: it is data in the prompt (see `topicsBlock`) and plain text in the Doc.
 */
export function cleanTopicLabel(raw: string | null | undefined): string {
  let s = (raw ?? "")
    .normalize("NFC")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")
    .replace(/[<>#*_`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:[–•-]\s+|[✓☐]\s*|§\s*\d+\.?\s*|\d+[.)]\s+)+/u, "")
    .replace(/^["'”“„«»]+|["'”“„«»]+$/gu, "")
    .replace(/[.:;,]+$/u, "")
    .trim();
  const words = s.split(" ");
  if (words.length > TOPIC_MAX_WORDS) s = words.slice(0, TOPIC_MAX_WORDS).join(" ");
  if (s.length > TOPIC_MAX_CHARS) s = s.slice(0, TOPIC_MAX_CHARS).replace(/\s+\S*$/u, "").trim() || s.slice(0, TOPIC_MAX_CHARS);
  return s;
}

/** A sane topic is at most this long (raw, outer quotes and spaces aside); longer is rejected. */
export const TOPIC_MAX_RAW_CHARS = 40;

/**
 * A `topic` Claude gave that is not a heading: over TOPIC_MAX_RAW_CHARS, or with a run of quotes
 * or commas (2026-12-03: a degenerate `Sommarbemanning','','',…` loop). The op is rejected, never
 * cleaned into a heading.
 */
export function isBadTopic(raw: string | null | undefined): boolean {
  const s = (raw ?? "").trim().replace(/^["'”“„«»]+|["'”“„«»]+$/gu, "").trim();
  if (s.length > TOPIC_MAX_RAW_CHARS) return true;
  return /["'”“„«»]\s*,|,\s*["'”“„«»]|,\s*,|["'”“„«»]{2,}/u.test(s);
}

/** How two labels are compared: case, spacing and punctuation aside. */
export const topicMatchKey = (label: string) =>
  label
    .normalize("NFC")
    .toLocaleLowerCase("sv")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** The next free topic key after every key in use (live, gone, or on a row). */
export function nextTopicKey(keys: Iterable<string>): string {
  let max = 0;
  for (const k of keys) if (isTopicKey(k)) max = Math.max(max, keyNo(k));
  return `ag-${max + 1}`;
}

/** A reference that starts with a topic key, any case ("ag-2", "AG-1", "ag-2 · Lokalen"). */
const KEY_REF = /^ag-(\d+)\b/i;

/**
 * Which topic Claude's `topic` reference names:
 * - starts with a key ("ag-2", "AG-1", a copied "ag-2 · Lokalen"): that live topic, else
 *   "current" (a gone or unknown key). Never a new heading that reads like a key.
 * - a label: the live topic with the same label; a gone one's label gives "current" (a heading
 *   a person deleted never comes back).
 * - null: a new label, or nothing usable.
 */
export function findTopic(ref: string | null | undefined, topics: Topic[]): Topic | "current" | null {
  const r = (ref ?? "").trim();
  if (!r) return null;
  const key = KEY_REF.exec(r);
  if (key) return topics.find((t) => !t.gone && t.key === `ag-${Number(key[1])}`) ?? "current";
  const k = topicMatchKey(cleanTopicLabel(r));
  if (!k) return null;
  const same = topics.filter((t) => topicMatchKey(t.label) === k);
  return same.find((t) => !t.gone) ?? (same.length ? "current" : null);
}

/**
 * A topic Doc (new Standard, lib/docs/create.ts `createTopicDoc`): a v1-layout meeting whose Doc
 * has the "Att göra" heading under the key `tasks` instead of v1's five section headings. Old v1
 * Docs ("Närvarande … Pågår nu") are never one, so they keep their sections.
 */
export function isTopicDoc(meeting: { layout?: string | null; section_ranges?: Record<string, unknown> | null }): boolean {
  const ranges = meeting.section_ranges ?? {};
  return (meeting.layout ?? "v1") === "v1" && typeof ranges.tasks === "string" && !("decision" in ranges);
}

/**
 * The outline the app's document shows (`meetings.agenda_outline`): the live topics that hold at
 * least one shown line, in key order (the order the meeting reached them). Never an empty heading.
 */
export function topicOutline(
  topics: Topic[],
  rows: Pick<NoteItemRow, "anchor" | "deleted_by_human" | "text" | "section">[],
): TopicOutlineItem[] {
  const used = new Set(
    rows.filter((r) => !r.deleted_by_human && r.text.trim() && r.section !== "now" && r.section !== "attendees").map((r) => r.anchor),
  );
  return topics
    .filter((t) => !t.gone && t.label.trim() && used.has(t.key))
    .sort((a, b) => keyNo(a.key) - keyNo(b.key))
    .map((t) => ({ key: t.key, label: t.label, role: "topic" as const }));
}

/** The kind of a line under a topic, in its order: facts, then ✓ decisions, then ☐ tasks. */
export function topicRank(section: NoteItemRow["section"]): number {
  return section === "decision" ? 1 : section === "action" ? 2 : 0;
}

export interface TopicGroup<T> {
  topic: Topic;
  facts: T[];
  decisions: T[];
  tasks: T[];
}

/**
 * The topic-led document as groups (for the Doc writer's tests and any reader without #114's
 * model): each live topic with a line, in key order, its facts, decisions and tasks in their own
 * order; then "Att göra": every task (primaries, wherever they are), in topic order. Server rows
 * (`info.*`), "now", attendees and tasks-section copies are not lines here.
 */
export function groupByTopic<T extends { anchor?: string | null; section: NoteItemRow["section"] }>(
  topics: Topic[],
  items: T[],
): { groups: TopicGroup<T>[]; tasks: T[] } {
  const lines = items.filter((i) => isTopicKey(i.anchor) && i.section !== "now" && i.section !== "attendees");
  const groups: TopicGroup<T>[] = [...topics]
    .filter((t) => !t.gone)
    .sort((a, b) => keyNo(a.key) - keyNo(b.key))
    .map((topic) => {
      const mine = lines.filter((l) => l.anchor === topic.key);
      return {
        topic,
        facts: mine.filter((l) => topicRank(l.section) === 0),
        decisions: mine.filter((l) => l.section === "decision"),
        tasks: mine.filter((l) => l.section === "action"),
      };
    })
    .filter((g) => g.facts.length + g.decisions.length + g.tasks.length > 0);
  return { groups, tasks: groups.flatMap((g) => g.tasks) };
}
