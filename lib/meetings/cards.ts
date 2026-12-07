import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ItemRole } from "@/lib/db/types";
import { hasTree } from "@/lib/foretag/tree";
import { readerImports } from "@/lib/history/reader-imports";
import { visible, type HomeNoteRow } from "@/lib/home/tasks";
import { isDecision, isTask } from "@/lib/meetings/summary";
import { parseStoredSummary, type StoredSummary } from "@/lib/summaries/ai";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { importTitle, isCheckinTopic, isSummaryTopic, meetingCard, type AiCardSource, type ImportedCard, type MeetingCardContent, type MeetingCards } from "./takeaways";

export type { ImportedCard, MeetingCards } from "./takeaways";

// The Möten tab's cards (lib/meetings/takeaways.ts): per meeting the title, who was there and at
// most three takeaways, and the imported protocols the viewer reads as cards of their own.
//
// Privacy, exactly as the meeting page (lib/home/meeting.ts) and the summary e-mail:
// - the meetings, their notes and the imports are read with the VIEWER's client (RLS: members, the
//   0050/0054 visibility of group and Privat meetings, 0082's import audience incl. "Bara jag");
// - the AI summary (0085) is drawn from the transcript, so its table is server-only: it is read
//   with the service role ONLY for the meetings transcript_visible_ids (0069) passes for this
//   viewer, never by org. Everyone else gets the notes only;
// - only the finished card (title, ≤ 3 lines, names) leaves this file: never a StoredSummary.

const PAGE = 1000;
const ID_CHUNK = 100;
// Decisions, tasks and Närvarande, also legacy rows without a kind.
const ITEM_FILTER = "kind.in.(decision,task,attendee),and(kind.is.null,section.in.(decision,action,attendees))";

/** A row as the meeting chain reads it (lib/meetings/summary.ts: decisions, tasks). */
export const chainItem = (r: CardItemRow) => ({ ...r, kind: r.kind ?? null, done: r.done ?? false, copy_of: r.copy_of ?? null, carried_from_meeting: r.carried_from_meeting ?? null, carried_from_id: r.carried_from_id ?? null });

const chunks = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

export type CardItemRow = Pick<HomeNoteRow, "meeting_id" | "id" | "section" | "kind" | "text" | "owner" | "anchor" | "locked" | "deleted_by_human" | "copy_of" | "carried_from_meeting" | "carried_from_id" | "done" | "position">;

/**
 * The decision, task and Närvarande rows of `ids` (the viewer's client: RLS), every page. The org
 * page reads them once for both the cards and the list's counts (lib/meetings/list.ts `withCounts`).
 */
export async function readCardItems(db: SupabaseClient, ids: string[]): Promise<CardItemRow[]> {
  const out: CardItemRow[] = [];
  for (const part of chunks(ids, ID_CHUNK)) {
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await db
        .from("note_items")
        .select("meeting_id, id, section, kind, text, owner, anchor, locked, deleted_by_human, copy_of, carried_from_meeting, carried_from_id, done, position")
        .in("meeting_id", part)
        .or(ITEM_FILTER)
        .order("meeting_id")
        .order("position")
        .order("id")
        .range(from, from + PAGE - 1);
      if (error) throw new Error(`meeting cards: items: ${error.message}`);
      const rows = (data ?? []) as CardItemRow[];
      out.push(...rows);
      if (rows.length < PAGE) break;
    }
  }
  return out;
}

/** The meetings among `ids` whose transcript `userId` may read (0069). A failure: none. */
export async function transcriptVisibleIds(userId: string | null, ids: string[], admin: SupabaseClient = supabaseAdmin()): Promise<Set<string>> {
  if (!userId || !ids.length) return new Set();
  const out = new Set<string>();
  for (const part of chunks(ids, ID_CHUNK)) {
    const { data, error } = await admin.rpc("transcript_visible_ids", { p_user: userId, p_ids: part });
    if (error) {
      console.error(`meeting cards: transcript_visible_ids: ${error.message}`.slice(0, 200));
      return new Set();
    }
    // Only ids that were asked about (never anything else the answer might hold).
    for (const id of (data ?? []) as unknown[]) if (typeof id === "string" && part.includes(id)) out.add(id);
  }
  return out;
}

/** The stored AI summaries (0085) of `ids`, which the caller has already checked. A failure: none. */
async function storedSummaries(ids: string[], admin: SupabaseClient): Promise<Map<string, StoredSummary>> {
  const out = new Map<string, StoredSummary>();
  for (const part of chunks(ids, ID_CHUNK)) {
    const { data, error } = await admin.from("meeting_ai_summaries").select("meeting_id, summary").in("meeting_id", part);
    if (error) {
      console.error(`meeting cards: summaries: ${error.message}`.slice(0, 200));
      return new Map();
    }
    for (const r of (data ?? []) as { meeting_id: string; summary: unknown }[]) {
      const s = parseStoredSummary(r.summary);
      if (s) out.set(r.meeting_id, s);
    }
  }
  return out;
}

const aiPart = (s: StoredSummary): AiCardSource => ({ gist: s.gist, decisions: s.decisions, topics: s.topics, talk: s.talk, tasks: s.tasks });

export interface MeetingCardsInput {
  orgId: string;
  /** The signed-in viewer (null: no AI summaries, no imports). */
  userId: string | null;
  isAdmin: boolean;
  /** The org row as read for the page (its kind and groups decide the import audience rule). */
  org: { kind?: string | null; groups_enabled?: boolean | null };
  /** The meetings the viewer's client listed (listMeetings), with the title the app already shows. */
  meetings: { id: string; title: string | null }[];
  /** "och" / "and", for an import's title. */
  and: string;
  /** The UI language (how a task is phrased). */
  locale?: "sv" | "en";
  /** The meetings' rows (`readCardItems`), when the caller has read them already. */
  items?: CardItemRow[];
}

/**
 * Every card of the Möten tab for this viewer. `db` is the viewer's own client; `admin` (the
 * service role) is used for the transcript check and, after it, the summaries it passed only.
 */
export async function loadMeetingCards(db: SupabaseClient, input: MeetingCardsInput, admin: SupabaseClient = supabaseAdmin()): Promise<MeetingCards> {
  const ids = input.meetings.map((m) => m.id);
  // The imports are read alongside the meetings (they need nothing from them). Imports are extra:
  // a failed read leaves them out, never the meetings.
  const importsRead = input.userId
    ? importedCards(db, input).catch((err: Error) => {
        console.error(`meeting cards: imports: ${err.message}`.slice(0, 200));
        return [] as ImportedCard[];
      })
    : Promise.resolve([] as ImportedCard[]);
  try {
    const [rows, roles, allowed] = await Promise.all([
      input.items ? Promise.resolve(input.items) : ids.length ? readCardItems(db, ids) : Promise.resolve([]),
      ids.length ? agendaRoles(db, ids) : Promise.resolve(new Map<string, Record<string, ItemRole>>()),
      transcriptVisibleIds(input.userId, ids, admin),
    ]);
    // Only what passed the check is ever read from the server-only table.
    const summaries = allowed.size ? await storedSummaries([...allowed], admin) : new Map<string, StoredSummary>();
    const byMeeting = new Map<string, CardItemRow[]>();
    for (const r of rows) byMeeting.set(r.meeting_id, [...(byMeeting.get(r.meeting_id) ?? []), r]);
    const cards: Record<string, MeetingCardContent> = {};
    for (const m of input.meetings) {
      const own = (byMeeting.get(m.id) ?? []).filter((r) => visible(r as HomeNoteRow, roles.get(m.id) ?? {}));
      const summary = allowed.has(m.id) ? summaries.get(m.id) : undefined;
      cards[m.id] = meetingCard({
        ai: summary ? aiPart(summary) : null,
        locale: input.locale,
        notesTitle: m.title,
        decisions: own.filter((r) => isDecision(chainItem(r))).map((r) => r.text),
        // Tasks written in this meeting; one carried in from last week belongs to that meeting.
        tasks: own.filter((r) => isTask(chainItem(r)) && r.carried_from_id == null).map((r) => ({ text: r.text, owner: r.locked ? null : r.owner })),
        attendees: own.filter((r) => r.section === "attendees" || r.kind === "attendee").map((r) => r.text),
      });
    }
    const imported = await importsRead;
    return { ok: true, cards, imported };
  } catch (err) {
    console.error(`meeting cards: ${(err as Error).message}`.slice(0, 200));
    return { ok: false };
  }
}

/** Each meeting's agenda roles (an old hidden Må-runda and info cells are never takeaways). */
async function agendaRoles(db: SupabaseClient, ids: string[]): Promise<Map<string, Record<string, ItemRole>>> {
  const out = new Map<string, Record<string, ItemRole>>();
  for (const part of chunks(ids, ID_CHUNK)) {
    const { data, error } = await db.from("meetings").select("id, agenda_roles").in("id", part);
    if (error) throw new Error(`meeting cards: roles: ${error.message}`);
    for (const r of (data ?? []) as { id: string; agenda_roles: Record<string, ItemRole> | null }[]) out.set(r.id, r.agenda_roles ?? {});
  }
  return out;
}

/** The imported protocols this viewer reads (0082: their own audience rule, also RLS), as cards. */
async function importedCards(db: SupabaseClient, input: MeetingCardsInput): Promise<ImportedCard[]> {
  const { meetings } = await readerImports(db, input.orgId, { userId: input.userId!, isAdmin: input.isAdmin }, hasTree(input.org));
  return meetings
    .filter((m) => m.id && m.items.length)
    .map((m) => {
      // Nothing said under a Må-runda heading shows (as the Översikt: importedUnderCheckin).
      const items = m.items.filter((i) => !isCheckinTopic(i.topic));
      const of = (k: string) => items.filter((i) => i.kind === k && !isSummaryTopic(i.topic));
      const summaryLine = items.find((i) => i.kind !== "topic" && isSummaryTopic(i.topic))?.text ?? null;
      const card = meetingCard({
        notesTitle: importTitle(m.subject, of("topic").map((i) => i.text), input.and),
        decisions: of("decision").map((i) => i.text),
        summaryLine,
        reports: of("report").map((i) => i.text),
        tasks: of("task").map((i) => ({ text: i.text, owner: i.owner })),
        attendees: [],
        locale: input.locale,
      });
      return { ...card, id: m.id!, date: m.date };
    });
}
