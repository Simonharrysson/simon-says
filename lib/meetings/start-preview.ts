import type { SupabaseClient } from "@supabase/supabase-js";
import { TOPIC_TASKS_TITLE } from "@/lib/docs/sections";
import { infoRows, type DocGroup, type DocLine, type MeetingDocument } from "@/lib/document/model";
import type { FormatProfile } from "@/lib/formats/schema";
import { isOtherLabel, OTHER_TOPICS, SIGNATURE_BLANK, skeletonBlocks, type SkeletonItem } from "@/lib/formats/skeleton";
import { ENKEL, TOM, type StandardKind } from "@/lib/formats/standard";
import type { HeroState } from "@/lib/meetings/next-meeting";

// The Nästa möte card's preview of the Doc "Starta mötet" will create, before it is created. Built
// from the same sources the Doc writer uses, so it can't say something the Doc won't:
// - a format (Veckomöte, Styrelseprotokoll, a learned one, a prepared agenda): `skeletonBlocks`,
//   exactly what `createFormatDoc` / Förbered möte write (lib/formats/skeleton.ts), with the
//   Datum and Tid cells the start fills (lib/agenda/anchor.ts);
// - Standard (Enkel): a topic Doc (lib/notes/topics.ts, `createMeetingDoc` with `topics`): the date
//   and who was there, then placeholder topic headings with a line or two under each (facts with
//   "–", a ✓ decision, a ☐ task), then "Att göra" (`TOPIC_TASKS_TITLE`), where every task collects;
//   the Doc writes that heading with the first task only, so the preview shows it only with tasks.
// Pure and free of Google clients: the card renders it on the server, the design gallery in the
// browser.

/** The marks the notes writer puts in front of a decision and a task (lib/docs/notes.ts formatItem). */
export const DECISION_MARK = "✓";
export const TASK_MARK = "☐";
/** The mark in front of a fact under a topic (lib/docs/format-render.ts DASH, without its space). */
export const FACT_MARK = "–";

export type PreviewBlock =
  /** The Doc's own title line (a format's H1, e.g. "Mötesprotokoll"). */
  | { type: "title"; text: string }
  | { type: "heading"; text: string }
  /** An info-table row: label and the value the start writes ("" = stays empty; `atStart`: the start time, written when it starts). */
  | { type: "field"; label: string; value: string; atStart?: true }
  /** An agenda item (numbered 1., 2. … when the format numbers them; § is in the text). */
  | { type: "item"; text: string; number: number | null }
  | { type: "subitem"; text: string }
  /** A line the notes will write: a quiet bar, with the mark it will carry. `width` in %. */
  | { type: "placeholder"; mark: typeof DECISION_MARK | typeof TASK_MARK | typeof FACT_MARK | null; width: number }
  /** A topic heading the notes will write as the meeting reaches it (Standard): a stronger bar. */
  | { type: "topic"; width: number }
  | { type: "para"; text: string };

/** How the start screen is told which template to use (StartOptions: formatProfileId / formatKind). */
export type TemplateStart = { formatProfileId: string } | { formatKind: StandardKind };

/**
 * One choice on the card: a built-in (Standard, Tom), the org's default format, or one of its
 * templates (each learned once from one uploaded protocol, 0093) as `f-<format_profiles id>`.
 */
export interface StartTemplate {
  /** "standard", "k-<standard kind>" or "f-<format_profiles id>". */
  key: string;
  name: string;
  start: TemplateStart;
  profile: FormatProfile;
  /** The förening's own default format (preselected when the viewer has no last meeting here). */
  isDefault?: boolean;
}

/** Standard: the topic Doc (Enkel, layout v1), the built-in default. */
export const STANDARD_KEY = "standard";
/** Tom: the near-blank format (lib/formats/standard.ts TOM). */
export const TOM_KEY = "k-tom";

/** The `?mall=` value for the start screen. */
export function templateParam(t: Pick<StartTemplate, "start">): string {
  return "formatProfileId" in t.start ? `f-${t.start.formatProfileId}` : `k-${t.start.formatKind}`;
}

/**
 * Standard's page (a topic Doc): Datum (the planned day, `plannedStart`) and Närvarande, two talking points as they will be
 * written (a heading, facts, a ✓ decision or a ☐ task), then "Att göra" with the tasks collected:
 * only because a talking point holds a task (lib/docs/topic-render.ts writes it with the first
 * task, never empty). Fixed widths, so the page reads as text and never differs between server and browser.
 */
export function topicPreview(date: string): PreviewBlock[] {
  const topics: PreviewBlock[] = [
    { type: "topic", width: 34 },
    { type: "placeholder", mark: FACT_MARK, width: 66 },
    { type: "placeholder", mark: FACT_MARK, width: 52 },
    { type: "placeholder", mark: DECISION_MARK, width: 58 },
    { type: "topic", width: 26 },
    { type: "placeholder", mark: FACT_MARK, width: 60 },
    { type: "placeholder", mark: TASK_MARK, width: 48 },
  ];
  const tasks = topics.filter((b) => b.type === "placeholder" && b.mark === TASK_MARK);
  return [
    { type: "field", label: "Datum", value: date },
    { type: "field", label: "Närvarande", value: "" },
    ...topics,
    ...(tasks.length ? [{ type: "heading", text: TOPIC_TASKS_TITLE } as PreviewBlock, ...tasks] : []),
  ];
}

/** One fact, one ✓ decision, one ☐ task: the notes layout under an item (lib/docs/notes.ts formatItem). */
export const NOTES_LAYOUT: PreviewBlock[] = [
  { type: "placeholder", mark: null, width: 62 },
  { type: "placeholder", mark: DECISION_MARK, width: 48 },
  { type: "placeholder", mark: TASK_MARK, width: 54 },
];

export interface PreviewInput {
  profile: FormatProfile;
  /** A prepared agenda's items (on), in order; absent: the format's default items. */
  items?: SkeletonItem[];
  /**
   * Swedish local `YYYY-MM-DD` of the planned meeting (`plannedStart`): the calendar event's or
   * prepared agenda's day, else today. anchorAgenda still writes the real day and start time.
   */
  date: string;
  /** The planned start (`HH:MM`), when known: shown in a template's Tid cell. Absent: "when you start". */
  time?: string | null;
  /**
   * Values the meeting will have for its other info cells, by slug (`infoSlug`): a calendar event's
   * location, a template's fixed text. A cell without one is left out, as the document leaves it out.
   */
  info?: Record<string, string>;
}

/**
 * The one source of the day (and time) every template's preview shows: the meeting the card is
 * about. A prepared agenda's day and time, else the calendar event's, else today (no time: a
 * meeting started now). Never today's date for a meeting planned on another day.
 */
export function plannedStart(state: HeroState, today: string): { date: string; time: string | null } {
  const hhmm = (t: string | null | undefined) => (t && /^\d{2}:\d{2}/.test(t) ? t.slice(0, 5) : null);
  if (state.kind === "prepared") return { date: state.prepared.date, time: hhmm(state.prepared.time) ?? (state.event?.date === state.prepared.date ? hhmm(state.event.time) : null) };
  if (state.kind === "unprepared" && state.event) return { date: state.event.date, time: hhmm(state.event.time) };
  return { date: today, time: null };
}

/** The new Doc's blocks, as the card shows them. */
export function previewBlocks(input: PreviewInput): PreviewBlock[] {
  const { profile } = input;
  // Standard is topic-led, unless the agenda was prepared (0096): then it has items like any format.
  if (profile.kind === ENKEL.kind && !input.items) return topicPreview(input.date);
  // The start fills the empty Datum and Tid cells (anchorAgenda): shown as the planned day and time
  // (`plannedStart`); without a planned time, "when you start", said quietly. Närvarande only from voices heard.
  const blocks = skeletonBlocks(profile, { items: input.items });
  // The format layout writes under each item: short facts, ✓ decisions, ☐ tasks. Shown once, as
  // quiet bars, under the item where loose topics land (else the first item).
  const items = blocks.flatMap((b) => (b.type === "item" ? [b.text] : []));
  // "Övriga punkter", else the format's own catch-all ("Övrigt"), else the first item.
  const bare = items.map((t) => t.replace(/^§\d+\s+/, ""));
  const topicAt = Math.max(0, bare.indexOf(OTHER_TOPICS) >= 0 ? bare.indexOf(OTHER_TOPICS) : bare.findIndex(isOtherLabel));
  const out: PreviewBlock[] = [];
  let n = 0;
  for (const b of blocks) {
    switch (b.type) {
      case "title":
        out.push({ type: "title", text: b.text });
        break;
      case "table":
        for (const [label] of b.rows)
          out.push(
            label === "Tid"
              ? input.time
                ? { type: "field", label, value: input.time }
                : { type: "field", label, value: "", atStart: true }
              : { type: "field", label, value: label === "Datum" ? input.date : "" },
          );
        break;
      case "heading":
        out.push({ type: "heading", text: b.text });
        break;
      case "item":
        n++;
        out.push({ type: "item", text: b.text, number: profile.numbering === "numbered" ? n : null });
        if (n - 1 === topicAt) out.push(...NOTES_LAYOUT);
        break;
      case "subitem":
        out.push({ type: "subitem", text: b.text });
        break;
      case "para":
        out.push({ type: "para", text: b.text });
        break;
    }
  }
  return out;
}

const SIGNATURE_TAIL = `: ${SIGNATURE_BLANK}`;

function skeletonLine(id: string, mark: Extract<PreviewBlock, { type: "placeholder" }>["mark"], width: number, copyOf: string | null = null): DocLine {
  const kind = mark === TASK_MARK ? "task" : mark === DECISION_MARK ? "decision" : "fact";
  return { id, kind, text: "", owner: null, ownerPersonId: null, due: null, dueDate: null, doneWhen: null, done: false, doneBy: null, carried: false, edited: false, docLine: "", copyOf, skeleton: width };
}

/**
 * The preview as the meeting's own document (components/document/MeetingDocument.tsx renders it,
 * read-only): the same blocks as `previewBlocks`, laid out the way the meeting page shows them.
 * The title; the format's info rows by the meeting's own rule (`infoRows`); the org's fixed
 * wording before and after; the agenda heading; each item a section (its words without "§n", as
 * the meeting's outline stores them; a prepared sub-point as the item's note); the lines still to
 * come as bars; the tasks section with the copies of the tasks, as the document collects them.
 */
export function previewDocument(input: PreviewInput): MeetingDocument {
  const { profile } = input;
  const blocks = previewBlocks(input);
  const groups: DocGroup[] = [];
  const before: string[] = [];
  const after: string[] = [];
  const signatures: string[] = [];
  let title: string | null = null;
  let agendaHeading: string | undefined;
  let tasks: DocGroup | null = null;
  // Where the next line goes: the last item or topic, the tasks section, or nowhere (a notes heading).
  let at: DocGroup | null = null;
  let headings = 0;
  let id = 0;
  for (const b of blocks) {
    switch (b.type) {
      case "title":
        title = b.text;
        break;
      case "field":
        // The header draws them: the format's info rows (`infoRows`), or the date line and Närvarande.
        break;
      case "heading":
        headings++;
        if (!groups.length && !tasks && b.text !== TOPIC_TASKS_TITLE) agendaHeading = profile.agendaHeading ? b.text : undefined;
        else if (b.text === profile.notesSection?.label && b.text !== profile.tasksSection?.label) at = null;
        else at = tasks ??= { key: "tasks", label: b.text, role: null, lines: [] };
        break;
      case "item":
        at = { key: `ag-${groups.length + 1}`, label: profile.numbering === "paragraph" ? b.text.replace(/^§\d+\s+/, "") : b.text, role: null, lines: [] };
        groups.push(at);
        break;
      case "topic":
        at = { key: `topic-${groups.length + 1}`, label: null, role: null, lines: [], skeleton: b.width };
        groups.push(at);
        break;
      case "subitem":
        if (at && at !== tasks) at.note = at.note ? `${at.note}\n${b.text}` : b.text;
        break;
      case "placeholder":
        at?.lines.push(skeletonLine(`sk-${++id}`, b.mark, b.width));
        break;
      case "para":
        if (b.text.endsWith(SIGNATURE_TAIL)) signatures.push(b.text.slice(0, -SIGNATURE_TAIL.length));
        else (headings ? after : before).push(b.text);
        break;
    }
  }
  // The tasks section holds a copy of every task (a format's preview draws its tasks under the item only).
  if (tasks && !tasks.lines.length)
    for (const g of groups) for (const l of g.lines) if (l.kind === "task") tasks.lines.push(skeletonLine(`${l.id}-t`, TASK_MARK, l.skeleton ?? 50, l.id));
  const info = infoRows(profile.infoTable, (slug) => input.info?.[slug]?.trim() || undefined);
  const fixed = before.length + after.length + signatures.length ? { fixed: { before, after, signatures } } : {};
  return {
    title,
    // The day only (noon UTC is the same day in Stockholm); the time is `preview.time`.
    startedAt: `${input.date}T12:00:00Z`,
    endedAt: null,
    attendees: [],
    groups,
    tasks,
    empty: false,
    preview: { time: input.time ?? null },
    ...(info ? { info } : {}),
    ...(agendaHeading ? { agendaHeading } : {}),
    ...fixed,
  };
}

/**
 * The card's templates: Standard, Tom, then the org's own default format when it is not one of its
 * templates (a standard format such as Veckomöte), then its templates (0093, newest first, each
 * under the name an admin gave it). The default is marked wherever it is. Keys are unique.
 */
export function startTemplates(input: {
  standardName: string;
  tomName: string;
  /** The förening's default format (`orgDefaultFormat`) and its display name. */
  def: { id: string | null; profile: FormatProfile; name: string };
  /** The org's templates (lib/templates/store.ts): `id` is the format_profiles id, newest first. */
  templates?: { id: string; profile: FormatProfile; name: string }[];
}): StartTemplate[] {
  const out: StartTemplate[] = [
    { key: STANDARD_KEY, name: input.standardName, start: { formatKind: "enkel" }, profile: ENKEL },
    { key: TOM_KEY, name: input.tomName, start: { formatKind: "tom" }, profile: TOM },
  ];
  const own: StartTemplate[] = [];
  for (const l of input.templates ?? []) {
    const key = `f-${l.id}`;
    if (!out.some((t) => t.key === key) && !own.some((t) => t.key === key)) own.push({ key, name: l.name, start: { formatProfileId: l.id }, profile: l.profile });
  }
  const { def } = input;
  if (def.profile.kind !== ENKEL.kind) {
    const start: TemplateStart = def.id ? { formatProfileId: def.id } : { formatKind: def.profile.kind as StandardKind };
    const key = templateParam({ start });
    const same = [...out, ...own].find((t) => t.key === key);
    if (same) same.isDefault = true;
    else out.push({ key, name: def.name, start, profile: def.profile, isDefault: true });
  }
  return [...out, ...own];
}

/**
 * The template preselected, stored in the DB: the one the viewer's last meeting here used
 * (`meetings.layout` v1 → Standard; else its `format_profile_id`, or the standard kind of that row
 * when the start ensured one for a kind), else the förening's default (its own format, or Standard).
 */
export function initialTemplate(
  templates: StartTemplate[],
  last: { layout?: string | null; format_profile_id?: string | null; kind?: string | null } | null,
): string {
  if (last?.layout === "v1") return STANDARD_KEY;
  const byId = last?.format_profile_id ? templates.find((t) => "formatProfileId" in t.start && t.start.formatProfileId === last.format_profile_id) : undefined;
  if (byId) return byId.key;
  const byKind = last?.kind ? templates.find((t) => "formatKind" in t.start && t.start.formatKind === last.kind) : undefined;
  if (byKind) return byKind.key;
  return templates.find((t) => t.isDefault)?.key ?? STANDARD_KEY;
}

/**
 * The viewer's last real meeting here, for the picker's default (`initialTemplate`): never a
 * Testmöte (a try-out in Tom must not become the förening's next default).
 */
export function lastTemplateMeeting(
  db: Pick<SupabaseClient, "from">,
  orgId: string,
  userId: string,
): PromiseLike<{ data: { layout: string | null; format_profile_id: string | null }[] | null; error: { message: string } | null }> {
  return db
    .from("meetings")
    .select("layout, format_profile_id")
    .eq("org_id", orgId)
    .eq("started_by", userId)
    .eq("is_test", false)
    .order("started_at", { ascending: false })
    .limit(1);
}

/** The start screen's `?mall=`: which format it preselects, only when it is one this förening offers. */
export function parseTemplateParam(raw: string | undefined | null): TemplateStart | null {
  if (!raw) return null;
  if (raw.startsWith("f-") && /^[0-9a-f-]{36}$/i.test(raw.slice(2))) return { formatProfileId: raw.slice(2) };
  const kind = raw.startsWith("k-") ? raw.slice(2) : null;
  return kind === "enkel" || kind === "veckomote" || kind === "styrelseprotokoll" || kind === "arsmote" || kind === "tom" ? { formatKind: kind } : null;
}

/**
 * Whether the Nästa möte card shows the page and its template picker to this viewer: to everyone
 * who may start (PR D). Every start follows the card's template in the Simon Says document; there
 * is no Doc to promise and no "Skriv inte i protokollet" any more. The one place the rule lives.
 */
export function cardShowsTemplates(_viewer: { isAdmin: boolean; company: boolean }): boolean {
  return true;
}

/**
 * How the card offers a new start in each state, given whether it has templates (`cardShowsTemplates`):
 * - "page": the page and picker are the card (not prepared);
 * - "expand": the just ended meeting stays the card; "Starta möte" opens the page and picker under it;
 * - "link": a plain "Starta möte" link (no templates, or a Företag without Förbered);
 * - "none": a meeting is running.
 * A prepared agenda shows its own page (fixed), decided by its format, not here.
 */
export function startOffer(state: "live" | "ending" | "ended" | "prepared" | "unprepared" | "start", hasTemplates: boolean): "page" | "expand" | "link" | "none" {
  if (state === "live" || state === "ending") return "none";
  if (!hasTemplates || state === "start" || state === "prepared") return "link";
  return state === "ended" ? "expand" : "page";
}
