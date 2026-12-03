import type { SupabaseClient } from "@supabase/supabase-js";
import { hasTree } from "@/lib/foretag/tree";
import { goalTierFor, type GoalTier, type Reader, type Viewer } from "@/lib/history/audience";
import { loadImportedHistory } from "@/lib/history/store";
import { buildOverview, type DashInput, type DashItem, type DashMeeting, type DashPerson, type Overview } from "./overview";

// Reads the org dashboard's rows with the caller's client (the page passes the user's, so RLS
// scopes everything to orgs they are a member of). Only counted meetings (not a Testmöte, ended),
// only decision and task rows (and their tasks copies), paged past PostgREST's 1000-row cap.
// The Översikt tab itself only reads `loadOverview` (meeting count and imported protocols).

const PAGE = 1000;
const ID_CHUNK = 100;
/** Older meetings than this many are left out (a weekly förening: about four years). */
export const MAX_MEETINGS = 200;

const ITEM_COLUMNS =
  "meeting_id, id, section, kind, text, owner, owner_person_id, due, done, deleted_by_human, copy_of, carried_from_meeting, carried_from_id, anchor, position";
// Decision and task rows, also legacy rows without a kind.
const ITEM_FILTER = "kind.in.(decision,task),and(kind.is.null,section.in.(decision,action))";

const chunks = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

async function paged<T>(label: string, query: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    if (error) throw new Error(`overview: ${label}: ${error.message}`);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

/**
 * Every counted meeting's decision and task rows: the basis of what is written for the whole org
 * (Förbered möte's recurring topics, goal proposals, a history digest). With the tree (0050, 0054)
 * only meetings for the whole org count: a group's or a Privat möte's rows never reach an org-wide
 * output, whoever's client reads them.
 */
export async function loadOverviewInput(db: SupabaseClient, orgId: string): Promise<DashInput> {
  const { data: org, error: orgError } = await db.from("orgs").select("*").eq("id", orgId).maybeSingle();
  if (orgError) throw new Error(`overview: org: ${orgError.message}`);
  const [meetings, peopleRes] = await Promise.all([
    loadCountedMeetings(db, orgId, "id, org_id, started_at, status, is_test, layout, agenda_roles, agenda_labels, title, context_id", hasTree(org)),
    db.from("people").select("id, name, role").eq("org_id", orgId),
  ]);
  if (peopleRes.error) throw new Error(`overview: people: ${peopleRes.error.message}`);
  const items: DashItem[] = [];
  for (const part of chunks(meetings.map((m) => m.id), ID_CHUNK)) {
    items.push(
      ...(await paged<DashItem>("items", (from, to) =>
        db.from("note_items").select(ITEM_COLUMNS).in("meeting_id", part).or(ITEM_FILTER).order("meeting_id").order("id").range(from, to),
      )),
    );
  }
  return { meetings, items, people: (peopleRes.data ?? []) as DashPerson[] };
}

async function loadCountedMeetings(db: SupabaseClient, orgId: string, columns: string, wholeOrgOnly = false): Promise<DashMeeting[]> {
  const base = db.from("meetings").select(columns).eq("org_id", orgId).eq("is_test", false);
  // A Privat möte never counts toward an org-wide output, even after a förening's groups are off.
  const { data, error } = await (wholeOrgOnly ? base.is("group_id", null).eq("private", false) : base.eq("private", false))
    .in("status", ["done", "abandoned"])
    .order("started_at", { ascending: false })
    .limit(MAX_MEETINGS);
  if (error) throw new Error(`overview: meetings: ${error.message}`);
  return (data ?? []) as unknown as DashMeeting[];
}

/** The Översikt's basis: own counted meetings and the imported old protocols `viewer` reads (a failed history read only leaves those out). */
export async function loadOverview(db: SupabaseClient, orgId: string, viewer: Viewer): Promise<Overview> {
  const [meetings, imported] = await Promise.all([
    loadCountedMeetings(db, orgId, "id, org_id, started_at, status, is_test"),
    loadImportedHistory(db, orgId, viewer).then(
      (h) => h.meetings,
      (err: Error) => {
        console.error("overview: imported protocols unavailable", err?.message);
        return [];
      },
    ),
  ]);
  return buildOverview(orgId, meetings, imported);
}

export interface OrgGoal {
  id: string;
  title: string;
  why: string | null;
  approved_at: string;
  tier: GoalTier;
  /** An admin marked it done (0095); never inferred. */
  done_at?: string | null;
  /** The meeting whose suggestion it came from (0095), its source. */
  from_meeting_id?: string | null;
}

/**
 * The ONE goal set `viewer` reads (0082: goals inherit the audience of the history they came
 * from; an admin's own tier, else admins for an admin, else alla). Picked here too, so it is the
 * same with the user's client (RLS picks it already) and the service role. `null` (a shared
 * artefact): the 'alla' set, read with the service role (a user's RLS may hide it behind theirs).
 */
export async function listGoals(db: SupabaseClient, orgId: string, viewer: Reader): Promise<OrgGoal[]> {
  const read = (cols: string) => db.from("org_goals").select(cols).eq("org_id", orgId).order("position");
  let res = await read("id, title, why, approved_at, tier, done_at, from_meeting_id");
  // A database without 0095 (deploy order): the goals as before, none done.
  if (res.error?.code === "42703") res = await read("id, title, why, approved_at, tier");
  const { data, error } = res;
  if (error) throw new Error(`overview: goals: ${error.message}`);
  const rows = (data ?? []) as unknown as OrgGoal[];
  const tier = goalTierFor(rows.map((r) => r.tier), viewer);
  return rows.filter((r) => r.tier === tier);
}

/** One open goal suggestion (0095), with the meeting it came from. */
export interface OrgGoalSuggestion {
  id: string;
  title: string;
  meetingId: string;
  /** The meeting's start, for "Från mötet 3 dec". */
  meetingAt: string | null;
  /** The line that was said (shown under the suggestion). */
  quote: string | null;
}

/**
 * The open goal suggestions the user may act on, newest first (at most `limit`). RLS: only an
 * admin who can see the suggestion's meeting reads it; anyone else gets none. Never throws: a
 * database without 0095 (or a read error) has none.
 */
export async function listGoalSuggestions(db: SupabaseClient, orgId: string, limit = 3): Promise<OrgGoalSuggestion[]> {
  const { data, error } = await db
    .from("goal_suggestions")
    .select("id, title, quote, meeting_id, meetings(started_at)")
    .eq("org_id", orgId)
    .eq("state", "open")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) {
    if (error.code !== "42P01") console.error(`overview: goal suggestions: ${error.code ?? error.message}`.slice(0, 200));
    return [];
  }
  return ((data ?? []) as unknown as { id: string; title: string; quote: string | null; meeting_id: string; meetings: { started_at: string | null } | { started_at: string | null }[] | null }[]).map((r) => {
    const m = Array.isArray(r.meetings) ? r.meetings[0] : r.meetings;
    return { id: r.id, title: r.title, meetingId: r.meeting_id, meetingAt: m?.started_at ?? null, quote: r.quote ?? null };
  });
}
