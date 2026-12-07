import "server-only";
import { hasTree } from "@/lib/foretag/tree";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ItemRole } from "@/lib/db/types";
import { docUrl } from "@/lib/ui/meetings";
import { meetingTitle, type TitleSource } from "@/lib/meetings/title";
import { readAgentStatuses } from "@/lib/agent/status";
import {
  countsMeeting,
  meetingCounts,
  myAgentTasks,
  myForeningTasks,
  myHandoffTasks,
  myPrivatTasks,
  pendingHandoffs,
  sortTasks,
  type HandoffRow,
  type HomeMeeting,
  type HomeNoteRow,
  type HomePerson,
  type HomeSpace,
  type MyTask,
  type PendingHandoff,
  type PrivatTaskRow,
  type RecentMeeting,
} from "./tasks";

// What the home page (/hem) reads, all with the user's own client: RLS returns only the spaces the
// user is a member of and what is in them, so the page can never show more than membership does.

/** Meetings read per förening (newest first): enough for a year of weekly meetings. */
export const MEETINGS_PER_SPACE = 60;
/** "Senaste mötena" on the home page. */
export const RECENT_MEETINGS = 6;

const fail = (what: string, error: { message: string }): never => {
  throw new Error(`loadHome: ${what}: ${error.message}`);
};

async function chunked<T>(ids: string[], read: (part: string[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, what: string): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await read(ids.slice(i, i + 100));
    if (error) fail(what, error);
    out.push(...(data ?? []));
  }
  return out;
}

const KIND_ORDER = { forening: 0, foretag: 1, privat: 2 } as const;

export interface HomeData {
  spaces: HomeSpace[];
  tasks: MyTask[];
  /** The user's own tasks (so every one may be ticked by them), sorted (sortTasks). */
  recent: RecentMeeting[];
  /** The user is in no förening and has never recorded in Privat. */
  brandNew: boolean;
  /** Föreningar where no one in the people list is linked to the user: their tasks can't be found. */
  unlinked: { id: string; name: string }[];
  /** The Doc of each förening meeting a task came from (for "Öppna dokumentet"). */
  docs: Record<string, string>;
  /** Företag (0050): tasks for people who can't see their meeting, waiting for this user's approval. */
  approvals: PendingHandoff[];
}

export interface LoadHomeOptions {
  /** "och" / "and", for a title made from the agenda (`meetingTitle`). */
  and?: string;
}

export async function loadHome(db: SupabaseClient, userId: string, opts: LoadHomeOptions = {}): Promise<HomeData> {
  // The user's spaces with their role, in one round (an inner join on their own membership row).
  // `*`: groups_enabled (0054) is read where the database has it.
  const { data: orgs, error: e2 } = await db.from("orgs").select("*, org_members!inner(role)").eq("org_members.user_id", userId);
  if (e2) fail("orgs", e2);
  const roleOf = new Map(((orgs ?? []) as { id: string; org_members: { role: string }[] }[]).map((o) => [o.id, o.org_members[0]?.role ?? "member"]));
  if (!roleOf.size) return { spaces: [], tasks: [], recent: [], brandNew: true, unlinked: [], docs: {}, approvals: [] };
  const spaces: HomeSpace[] = ((orgs ?? []) as { id: string; name: string; kind: string; groups_enabled?: boolean }[])
    .map((o) => ({
      id: o.id,
      name: o.name,
      kind: o.kind === "privat" ? ("privat" as const) : o.kind === "foretag" ? ("foretag" as const) : ("forening" as const),
      isAdmin: roleOf.get(o.id) === "admin",
      tree: hasTree(o),
    }))
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, "sv") : KIND_ORDER[a.kind] - KIND_ORDER[b.kind]));
  // "Vem av dessa är du?" (0051) is a förening's only; "annat" (0072) lists as a förening here but
  // its admins place people, like a company.
  const claimable = new Set(((orgs ?? []) as { id: string; kind: string }[]).filter((o) => (o.kind ?? "forening") === "forening").map((o) => o.id));
  // Föreningar and Företag share the note-row path (RLS narrows a Företag to what the user may see).
  const foreningIds = spaces.filter((s) => s.kind === "forening" || s.kind === "foretag").map((s) => s.id);
  // Handoffs (0050, 0054): a Företag, a förening with groups, or one that had them (its Privat
  // möten still hold tasks). RLS returns none for a förening that never had groups.
  const foretagIds = spaces.filter((s) => s.kind !== "privat").map((s) => s.id);
  const privat = spaces.find((s) => s.kind === "privat") ?? null;

  // Finished meetings per space, newest first (a förening's `title` once 0048 is there: select *).
  // All spaces at once (one round, not one per space), kept in space order.
  const perSpace = await Promise.all(
    spaces.map(async (space) => {
      const { data, error } = await db
        .from("meetings")
        .select("*")
        .eq("org_id", space.id)
        .eq("status", "done")
        .eq("is_test", false)
        .order("started_at", { ascending: false })
        .limit(MEETINGS_PER_SPACE);
      if (error) fail("meetings", error);
      return (data ?? []) as HomeMeeting[];
    }),
  );
  const meetings: HomeMeeting[] = perSpace.flat();
  const foreningMeetings = meetings.filter((m) => foreningIds.includes(m.org_id));
  const privatMeetings = meetings.filter((m) => privat && m.org_id === privat.id && m.context_id);

  // Tasks the user's own meetings gave Claude ("Hos Claude"), with Claude's progress (0065).
  const ran = foreningMeetings.filter((m) => m.started_by === userId).map((m) => m.id);
  // The note rows, people, Privat, handoffs and Claude's progress need nothing from each other: one round.
  const [rows, people, privatPart, handoffs, statuses] = await Promise.all([
    chunked<HomeNoteRow>(
      foreningMeetings.map((m) => m.id),
      (part) => db.from("note_items").select("*").in("meeting_id", part).in("section", ["action", "decision"]),
      "note_items",
    ),
    foreningIds.length
      ? chunked<HomePerson>(foreningIds, (part) => db.from("people").select("id, org_id, name, role, member_user_id").in("org_id", part), "people")
      : Promise.resolve([] as HomePerson[]),
    loadPrivat(),
    // Företag (0050): reviewed tasks from meetings the user can't see, and those waiting for their approval.
    foretagIds.length
      ? chunked<HandoffRow>(
          foretagIds,
          (part) =>
            db
              .from("task_handoffs")
              .select("id, org_id, meeting_id, owner_person_id, text, due, due_date, from_name, status, done, created_at")
              .in("org_id", part)
              .in("status", ["pending", "approved"]),
          "task_handoffs",
        )
      : Promise.resolve([] as HandoffRow[]),
    readAgentStatuses(db, ran),
  ]);
  const { privatTasks, privatCounts, contextNames } = privatPart;

  async function loadPrivat() {
    let privatTasks: MyTask[] = [];
    const privatCounts = new Map<string, { decisions: number; tasks: number }>();
    const contextNames = new Map<string, string>();
    if (privat) {
      const { data: contexts, error: e3 } = await db.from("contexts").select("id, name").eq("org_id", privat.id);
      if (e3) fail("contexts", e3);
      for (const c of contexts ?? []) contextNames.set(c.id as string, c.name as string);
      const taskRows = await chunked<PrivatTaskRow>(
        [...contextNames.keys()],
        (part) => db.from("context_tasks").select("id, context_id, meeting_id, text, owner, done, done_at, created_at, position, mine").in("context_id", part),
        "context_tasks",
      );
      const { data: starts, error: e5 } = taskRows.length
        ? await db.from("meetings").select("id, started_at").eq("org_id", privat.id)
        : { data: [], error: null };
      if (e5) fail("privat meetings", e5);
      privatTasks = myPrivatTasks({ space: privat, tasks: taskRows, contexts: [...contextNames].map(([id, name]) => ({ id, name })), meetings: (starts ?? []) as HomeMeeting[] });
      const ids = privatMeetings.slice(0, RECENT_MEETINGS).map((m) => m.id);
      if (ids.length) {
        const { data: sums, error: e6 } = await db.from("private_summaries").select("meeting_id, decisions").in("meeting_id", ids);
        if (e6) fail("private_summaries", e6);
        for (const id of ids) {
          const s = (sums ?? []).find((x) => x.meeting_id === id);
          privatCounts.set(id, { decisions: (s?.decisions as string[] | undefined)?.length ?? 0, tasks: taskRows.filter((t) => t.meeting_id === id).length });
        }
      }
    }
    return { privatTasks, privatCounts, contextNames };
  }

  const tasks = sortTasks([
    ...myForeningTasks({ userId, spaces, meetings: foreningMeetings, rows, people }),
    ...myAgentTasks({ userId, spaces, meetings: foreningMeetings, rows, people, statuses }),
    ...myHandoffTasks({ userId, spaces, handoffs, people }),
    ...privatTasks,
  ]);
  const approvals = pendingHandoffs({ spaces, handoffs, people });

  const spaceOf = new Map(spaces.map((s) => [s.id, s]));
  const latest = [...foreningMeetings, ...privatMeetings]
    .filter(countsMeeting)
    .sort((a, b) => b.started_at.localeCompare(a.started_at))
    .slice(0, RECENT_MEETINGS);
  const recent: RecentMeeting[] = latest
    .map((m) => {
      const space = spaceOf.get(m.org_id)!;
      const isPrivat = space.kind === "privat";
      const counts = isPrivat
        ? (privatCounts.get(m.id) ?? { decisions: 0, tasks: 0 })
        : meetingCounts(rows.filter((r) => r.meeting_id === m.id), (m.agenda_roles ?? {}) as Record<string, ItemRole>);
      const title = isPrivat
        ? (typeof m.title === "string" && m.title.trim()) || (m.context_id ? (contextNames.get(m.context_id) ?? null) : null)
        : // THE title (lib/meetings/title.ts), as the meeting's card and page say it.
          meetingTitle(m as HomeMeeting & TitleSource, opts.and ?? "och");
      return {
        id: m.id,
        spaceId: space.id,
        spaceName: space.name,
        spaceKind: space.kind,
        startedAt: m.started_at,
        title,
        ...counts,
        href: isPrivat ? `/privat/mote/${m.id}` : `/orgs/${space.id}/mote/${m.id}`,
      };
    });

  const brandNew = foreningIds.length === 0 && privatMeetings.length === 0 && privatTasks.length === 0;
  const unlinked = spaces
    .filter((s) => claimable.has(s.id) && !people.some((p) => p.org_id === s.id && p.member_user_id === userId))
    .map((s) => ({ id: s.id, name: s.name }));
  const docs: Record<string, string> = {};
  for (const m of foreningMeetings) if (m.doc_id) docs[m.id] = docUrl(m.doc_id);
  return { spaces, tasks, recent, brandNew, unlinked, docs, approvals };
}
