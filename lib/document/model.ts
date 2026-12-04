import type { AgendaOutlineItem, ItemRole, MeetingRow, NoteItemRow } from "@/lib/db/types";
import { formatLine, kindRank, type LineCtx } from "@/lib/docs/format-render";
import { clean, toNotesItem } from "@/lib/docs/notes-pure";
import type { FormatProfile } from "@/lib/formats/schema";
import { ownerLabel, resolveOwner, type RolePerson } from "@/lib/people/roles";
import { isLegacyCheckin, isLegacyCheckinRole } from "@/lib/meetings/legacy-checkin";
import { stockholmDay } from "@/lib/notes/tasks";
import { isAppTopicMeeting, isTopicDoc } from "@/lib/notes/topics";

// The meeting's protocol as the app shows it (spec 2026-12-02 "The protocol lives in Simon Says",
// PR A): one model for the live page, the meeting page and (later) the start card's preview.
// The structure is the Doc writer's (lib/docs/format-render.ts): title, date, who was there, the
// agenda items in order, under each its facts, then ✓ decisions, then ☐ tasks (kindRank, then
// position), and the tasks section ("Vad ska vi göra till nästa gång?") with the tasks copies.
// A meeting without agenda anchors (v1, no Doc) has one notes group and the tasks section.
// Pure: from stored rows only. Never the "now" line, a Må-runda item or an info cell.

export type LineKind = "fact" | "decision" | "task";

export interface DocLine {
  id: string;
  kind: LineKind;
  /** The line's own words, without ✓/☐/"– " (a structured task: without its owner, due or done-when). */
  text: string;
  /** The owner's name (a person of the org when resolved), null when not known. */
  owner: string | null;
  ownerPersonId: string | null;
  /** The due as said ("fredag") or set ("5 dec"). */
  due: string | null;
  /** YYYY-MM-DD when known. */
  dueDate: string | null;
  doneWhen: string | null;
  done: boolean;
  /** Who ticked it in Simon Says (0091 done_by), by name when they are one of the org's people; else null. */
  doneBy: string | null;
  carried: boolean;
  /** A person wrote or changed the line (in the app or in the Doc): the notes engine leaves it alone. */
  edited: boolean;
  /** The line exactly as the Doc writer renders it (formatLine), without a placement prefix. */
  docLine: string;
  /** A tasks-section copy: the id of the task under its agenda item. */
  copyOf: string | null;
  /** The start card's preview only: a line still to come, drawn as a quiet bar this wide (%), never words. */
  skeleton?: number;
}

export interface DocGroup {
  /** `ag-<n>`, "notes" or "tasks". */
  key: string;
  /** The heading as written; null: no label known (the page names it by number or a default). */
  label: string | null;
  role: ItemRole | null;
  lines: DocLine[];
  /** The note the item was prepared with (0096), shown under the heading; never a line. */
  note?: string;
  /** The start card's preview only: a heading still to come (a Standard talking point), a bar this wide (%). */
  skeleton?: number;
}

export interface MeetingDocument {
  title: string | null;
  startedAt: string;
  endedAt: string | null;
  attendees: string[];
  /** The agenda items in order (each shown, even without lines), then the notes group when it has lines. */
  groups: DocGroup[];
  /** The tasks section ("Vad ska vi göra till nästa gång?"); null when the format has none and nothing is in it. */
  tasks: DocGroup | null;
  /** Nothing written yet (the agenda may still be there). */
  empty: boolean;
  /** The template's own fixed wording (0093) and signature lines; absent when it has none. */
  fixed?: { before: string[]; after: string[]; signatures: string[] };
  /**
   * The format's info table (Datum, Tid, Plats, Närvarande …), in its order, shown in the header in
   * place of the date line: the day and time from the meeting, Närvarande from `attendees`, any
   * other cell from its `info.<slug>` row, only when it has a value (`infoRows`). Absent: the
   * format has no info table.
   */
  info?: InfoRow[];
  /** The format's agenda heading ("Dagordning"), above the items; absent when it has none. */
  agendaHeading?: string;
  /**
   * The start card's preview (lib/meetings/start-preview.ts previewDocument): what is still to come
   * is drawn as bars, and the time is the planned one (`HH:MM`), or null: written when it starts.
   */
  preview?: { time: string | null };
}

export interface InfoRow {
  label: string;
  /** date / time / attendees: from the meeting; text: `value`. */
  field: "date" | "time" | "attendees" | "text";
  value?: string;
}

/** A Doc info cell's slug ("Närvarande" → "narvarande"), the `info.<slug>` anchor its row carries. */
export const infoSlug = (label: string) =>
  label
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/**
 * The format's info table as rows: the one rule for the meeting and its preview. Datum, Tid and
 * Närvarande always (the meeting fills them); any other cell (Plats …) only with a value, else it
 * is left out, so a preview never promises a cell the meeting won't fill. Undefined without a table.
 */
export function infoRows(table: string[] | null | undefined, valueOf: (slug: string) => string | undefined = () => undefined): InfoRow[] | undefined {
  if (!table?.length) return undefined;
  return table.map((label) => {
    const slug = infoSlug(label);
    if (slug === "datum" || slug === "date") return [{ label, field: "date" as const }];
    if (slug === "tid" || slug === "time") return [{ label, field: "time" as const }];
    if (slug === "narvarande" || slug === "present" || slug === "attendees") return [{ label, field: "attendees" as const }];
    const value = valueOf(slug);
    return value ? [{ label, field: "text" as const, value }] : [];
  }).flat();
}

export type DocMeeting = Pick<MeetingRow, "id" | "started_at"> &
  Partial<Pick<MeetingRow, "ended_at" | "title" | "agenda_outline" | "agenda_labels" | "agenda_roles" | "layout" | "doc_id" | "section_ranges">>;

export interface DocInput {
  meeting: DocMeeting;
  rows: NoteItemRow[];
  /** The meeting's format (labels and the tasks section). */
  profile: Pick<FormatProfile, "tasksSection" | "notesSection" | "title"> & Partial<FormatProfile>;
  /** The org's people, for owner names and the Doc's owner labels. */
  people?: RolePerson[];
  /** User id → name (the org's people linked to a member), for "✓ av Anna". */
  userNames?: Record<string, string>;
}

const agKey = (k: string | null | undefined): k is string => typeof k === "string" && /^ag-\d+$/.test(k);
const agNo = (k: string) => Number(k.slice(3));
/** A leading dash, bullet or our own ✓/☐ (a line a person edited in the Doc keeps them): never shown twice. */
const stripMarks = (s: string) => clean(s).replace(/^(?:[–•-]\s+|[✓☐]\s*)+/u, "");

export function lineKind(row: Pick<NoteItemRow, "section" | "kind">): LineKind {
  if (row.kind === "decision" || (row.kind == null && row.section === "decision")) return "decision";
  if (row.kind === "task" || (row.kind == null && row.section === "action")) return "task";
  return "fact";
}

/** A row the document shows at all. */
export function shownRow(r: NoteItemRow, roles: Record<string, ItemRole>): boolean {
  if (r.deleted_by_human || r.section === "now" || r.section === "attendees") return false;
  if (r.anchor && (r.anchor.startsWith("info.") || isLegacyCheckin(roles, r.anchor))) return false;
  return stripMarks(r.text) !== "";
}

/** The line as the app shows it, and as the Doc writer would write it. */
export function docLineOf(row: NoteItemRow, ctx: LineCtx, people: RolePerson[], userNames: Record<string, string> = {}): DocLine {
  const kind = lineKind(row);
  // A line a person edited in the Doc (locked, no app edit): its paragraph is the truth, owner and all.
  const docText = row.locked && !row.edited_at;
  const item = toNotesItem(row);
  const person = !docText && row.owner ? resolveOwner(row.owner, people) : null;
  const owner = docText ? null : row.owner ? clean(person?.name ?? row.owner) : null;
  const today = ctx.today;
  return {
    id: row.id,
    kind,
    text: stripMarks(row.text),
    owner: owner || null,
    ownerPersonId: docText ? null : (row.owner_person_id ?? person?.id ?? null),
    due: docText ? null : row.due ? clean(row.due) : null,
    dueDate: docText ? null : (row.due_date ?? null),
    doneWhen: docText ? null : row.done_when ? clean(row.done_when) : null,
    done: row.done === true,
    doneBy: row.done === true && row.done_by ? (userNames[row.done_by] ?? null) : null,
    carried: row.carried_from_id != null,
    edited: row.locked === true || row.edited_at != null,
    docLine: docText ? clean(row.text) : formatLine(item, ctx),
    copyOf: row.copy_of ?? (row.id.endsWith("-t") ? row.id.slice(0, -2) : null),
  };
}

const byDocOrder = (a: NoteItemRow, b: NoteItemRow) => kindRank(a.section) - kindRank(b.section) || a.position - b.position || a.id.localeCompare(b.id);

/** The Doc writer's owner label for a task line ("Ordförande" when the format groups by role). */
export function lineCtx(meeting: DocMeeting, profile: DocInput["profile"], people: RolePerson[]): LineCtx {
  const groupBy = profile.tasksSection?.groupBy ?? "person";
  return {
    profile: profile as FormatProfile,
    ownerLabel: (owner: string) => ownerLabel(resolveOwner(owner, people), owner, groupBy),
    ...(meeting.started_at ? { today: stockholmDay(meeting.started_at) } : {}),
  };
}

/** The agenda items in order: the outline (0091), else the stored labels and the rows' anchors by number. */
export function agendaOrder(meeting: DocMeeting, rows: NoteItemRow[]): { key: string; label: string | null; role: ItemRole | null; note?: string }[] {
  const roles = meeting.agenda_roles ?? {};
  const labels = meeting.agenda_labels ?? {};
  const outline = (Array.isArray(meeting.agenda_outline) ? meeting.agenda_outline : []).filter(
    (o): o is AgendaOutlineItem => Boolean(o) && agKey(o.key) && typeof o.label === "string",
  );
  const out: { key: string; label: string | null; role: ItemRole | null; note?: string }[] = outline.map((o) => ({
    key: o.key,
    label: clean(o.label) || labels[o.key] || null,
    role: (roles[o.key] ?? o.role ?? null) as ItemRole | null,
    ...(typeof o.note === "string" && o.note.trim() ? { note: o.note.trim() } : {}),
  }));
  const seen = new Set(out.map((o) => o.key));
  const rest = [...new Set([...Object.keys(roles), ...Object.keys(labels), ...rows.map((r) => r.anchor)].filter(agKey))]
    .filter((k) => !seen.has(k))
    .sort((a, b) => agNo(a) - agNo(b));
  for (const key of rest) out.push({ key, label: labels[key] ?? null, role: (roles[key] ?? null) as ItemRole | null });
  return out;
}

/** A topic-led meeting: a topic Doc, or Standard / Privat without a Doc (lib/notes/topics.ts). */
const topicLed = (meeting: DocMeeting) => isTopicDoc(meeting) || isAppTopicMeeting(meeting);

export function buildDocument(input: DocInput): MeetingDocument {
  const { meeting, profile } = input;
  const people = input.people ?? [];
  const roles = (meeting.agenda_roles ?? {}) as Record<string, ItemRole>;
  const ctx = lineCtx(meeting, profile, people);
  const rows = input.rows.filter((r) => shownRow(r, roles)).sort(byDocOrder);

  const order = agendaOrder(meeting, input.rows).filter((o) => !isLegacyCheckinRole(o.role));
  const groups: DocGroup[] = order.map((o) => ({ key: o.key, label: o.label, role: o.role, lines: [], ...(o.note ? { note: o.note } : {}) }));
  const byKey = new Map(groups.map((g) => [g.key, g]));
  const notes: DocGroup = { key: "notes", label: profile.notesSection?.label ?? null, role: null, lines: [] };
  const tasks: DocGroup = { key: "tasks", label: profile.tasksSection?.label ?? null, role: null, lines: [] };

  for (const r of rows) {
    const line = docLineOf(r, ctx, people, input.userNames);
    if (agKey(r.anchor) && byKey.has(r.anchor)) byKey.get(r.anchor)!.lines.push(line);
    else if (r.anchor === "tasks" || (!r.anchor && line.kind === "task")) tasks.lines.push(line);
    else notes.lines.push(line);
  }
  const attendees = input.rows
    .filter((r) => !r.deleted_by_human && r.section === "attendees")
    .sort((a, b) => a.position - b.position)
    .map((r) => clean(r.text).replace(/^Närvarande:\s*/i, ""))
    .filter(Boolean);

  const infoText = (slug: string) => {
    const row = input.rows.find((r) => !r.deleted_by_human && r.anchor === `info.${slug}`);
    return row ? clean(row.text) || undefined : undefined;
  };
  const info = infoRows(profile.infoTable, infoText);
  const all = [...groups, notes, tasks];
  const fixed = { before: profile.intro ?? [], after: profile.outro ?? [], signatures: profile.signatures ?? [] };
  const hasFixed = fixed.before.length + fixed.after.length + fixed.signatures.length > 0;
  return {
    ...(hasFixed ? { fixed } : {}),
    ...(info ? { info } : {}),
    ...(profile.agendaHeading && groups.length ? { agendaHeading: profile.agendaHeading } : {}),
    title: clean(meeting.title ?? "") || null,
    startedAt: meeting.started_at,
    endedAt: meeting.ended_at ?? null,
    attendees,
    groups: notes.lines.length ? [...groups, notes] : groups,
    // A topic-led meeting (Standard, Privat) writes "Att göra" lazily, as its Doc does (PR #115):
    // only once there is a task. Every other format keeps its tasks section, empty or not.
    tasks: tasks.lines.length || (profile.tasksSection && !topicLed(meeting)) ? tasks : null,
    empty: all.every((g) => g.lines.length === 0),
  };
}

/** Every line of the document, in reading order (for finding one by id). */
export function documentLines(doc: MeetingDocument): DocLine[] {
  return [...doc.groups.flatMap((g) => g.lines), ...(doc.tasks?.lines ?? [])];
}
