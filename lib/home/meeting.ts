import "server-only";
import { exportState } from "@/lib/export/google-state";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readAgentStatuses } from "@/lib/agent/status";
import { agentState, isAgentTask, statusKey, type AgentStatusRow } from "@/lib/agent/tasks";
import { readMeetingSeconds } from "@/lib/meetings/duration";
import { firstSourceMs, readMoments, type MomentLine } from "@/lib/meetings/moments";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { isCopy, isDecision, isTask } from "@/lib/meetings/summary";
import { docUrl, meetingDeleteState } from "@/lib/ui/meetings";
import type { MeetingStatus } from "@/lib/db/types";
import type { StoredSummary } from "@/lib/summaries/ai";
import { transcriptVisible } from "@/lib/summaries/visibility";
import { mayTickTask } from "@/lib/document/rules";
import { countsMeeting, isMine, myPersonIds, type HomeMeeting, type HomeNoteRow, type HomePerson, type MyTask } from "./tasks";
import { isLegacyCheckin } from "@/lib/meetings/legacy-checkin";
import { meetingTitle, type TitleSource } from "@/lib/meetings/title";

// A förening meeting's page in the app (/orgs/<id>/mote/<meetingId>): its decisions and tasks
// from the stored notes, read with the user's own client (members only: RLS), and which tasks the
// user may tick (their own, or every one for an admin; only after a finished real meeting).

export interface MeetingTask extends MyTask {
  owner: string | null;
  canTick: boolean;
  mine: boolean;
  /** 0069: where in the meeting it was said (meeting-relative ms), only when the viewer may read that transcript. */
  saidAtMs?: number | null;
  /** 0090: the owner was set from what they said ("jag skickar den"), and nobody changed it since. */
  ownerFromSpeech?: boolean;
}

/** A decision with its moment (0069): `saidAtMs` only when the viewer may read that transcript. */
export interface MeetingDecision {
  itemId: string;
  text: string;
  saidAtMs: number | null;
}

export interface OrgMeetingPage {
  /** `kind` (förening | foretag) when the loader read it. */
  org: { id: string; name: string; kind?: string };
  meeting: {
    id: string;
    startedAt: string;
    status: string;
    title: string | null;
    isTest: boolean;
    endedAt?: string | null;
    /** How long it lasted (lib/meetings/duration.ts: never shorter than its transcript); null while running. */
    durationSeconds?: number | null;
  };
  decisions: string[];
  /** The same decisions with their item ids and moments (0069), in the same order. */
  decisionItems?: MeetingDecision[];
  /** The Närvarande rows (as written: one name or a typed list each). */
  attendees?: string[];
  tasks: MeetingTask[];
  isAdmin: boolean;
  docUrl: string | null;
  /**
   * "Spara i Google Docs" (0094): the one export at the end, done (with its Doc) or failed (the page
   * offers "Försök igen"). Null: none (off, not exported, or still running). Never for a guest.
   */
  googleExport?: { status: "done" | "failed"; url: string | null } | null;
  /**
   * The viewer is a guest (0067): a calendar guest outside the people list who signed in through
   * their invite mail and holds a grant to THIS meeting only. Read-only; no Doc, no förening links.
   */
  guest?: boolean;
  /** Admins only: the meeting's guest grants (0067), live or revoked, for the attendee list. */
  guests?: MeetingGuest[];
  /** The structured summary (0085), the same one the e-mail was made from; null: none. */
  aiSummary?: StoredSummary | null;
  /** "Radera mötet" (admins and its starter, never a guest, never while it runs): the org page's cards have no controls. */
  canDelete?: boolean;
}

export interface MeetingGuest {
  userId: string;
  email: string;
  name: string | null;
  revoked: boolean;
}

const text = (s: string | null | undefined) => (s ?? "").normalize("NFC").replace(/\s+/g, " ").trim() || null;

export async function loadOrgMeeting(db: SupabaseClient, userId: string, orgId: string, meetingId: string, opts: { and?: string } = {}): Promise<OrgMeetingPage | null> {
  const [{ data: org, error: e1 }, { data: meeting, error: e2 }, { data: member, error: e3 }] = await Promise.all([
    db.from("orgs").select("id, name, kind, google_export").eq("id", orgId).maybeSingle(),
    db.from("meetings").select("*").eq("id", meetingId).eq("org_id", orgId).maybeSingle(),
    db.from("org_members").select("role").eq("org_id", orgId).eq("user_id", userId).maybeSingle(),
  ]);
  if (e1 || e2 || e3) throw new Error(`loadOrgMeeting: ${(e1 ?? e2 ?? e3)!.message}`);
  if (!member) return meeting ? loadGuestMeeting(db, userId, orgId, meeting as HomeMeeting & { ended_at?: string | null }, opts.and) : null;
  if (!org || org.kind === "privat" || !meeting) return null;
  const m = meeting as HomeMeeting & { notes_tab_id?: string | null; ended_at?: string | null };
  const [{ data: rows, error: e4 }, { data: people, error: e5 }, statuses] = await Promise.all([
    db.from("note_items").select("*").eq("meeting_id", meetingId).order("position"),
    db.from("people").select("id, org_id, name, role, member_user_id").eq("org_id", orgId),
    readAgentStatuses(db, [meetingId]),
  ]);
  if (e4 || e5) throw new Error(`loadOrgMeeting: ${(e4 ?? e5)!.message}`);
  const [moments, durationSeconds] = await Promise.all([
    meetingMoments(userId, meetingId, (rows ?? []) as HomeNoteRow[]),
    readMeetingSeconds(m),
  ]);
  const page = buildOrgMeeting({
    moments,
    userId,
    org: { id: org.id, name: org.name },
    meeting: m,
    role: member.role as string,
    rows: (rows ?? []) as HomeNoteRow[],
    people: (people ?? []) as HomePerson[],
    statuses,
    and: opts.and,
  });
  // Admins see the meeting's guest grants (0067) and can take them away.
  let guests: MeetingGuest[] | undefined;
  if (member.role === "admin") {
    const { data: g, error: e6 } = await db.from("meeting_guests").select("user_id, email, name, revoked_at").eq("meeting_id", meetingId).order("granted_at");
    if (e6) console.error(`loadOrgMeeting: guests: ${e6.message}`);
    guests = ((g ?? []) as { user_id: string; email: string; name: string | null; revoked_at: string | null }[]).map((r) => ({
      userId: r.user_id,
      email: r.email,
      name: r.name,
      revoked: Boolean(r.revoked_at),
    }));
  }
  const aiSummary = await viewerSummary(userId, meetingId);
  // "Försök igen" only while the org still exports (turned off: the failure is history).
  const googleExport = page.googleExport?.status === "failed" && (org as { google_export?: boolean }).google_export !== true ? null : page.googleExport;
  return { ...page, googleExport, aiSummary, meeting: { ...page.meeting, durationSeconds }, org: { ...page.org, kind: org.kind as string }, ...(guests?.length ? { guests } : {}) };
}

/**
 * The moments of a meeting's decisions and tasks the viewer may follow (0069): rows with sources,
 * checked by transcript_moment_lines() (the visibility rule, and that the segments exist). A failed
 * read shows no links rather than failing the page.
 */
export async function meetingMoments(userId: string, meetingId: string, rows: HomeNoteRow[]): Promise<Map<string, MomentLine[]>> {
  const ids = rows.filter((r) => !r.deleted_by_human && (r.section === "decision" || r.section === "action") && r.source_segment_ids?.length).map((r) => r.id);
  if (!ids.length) return new Map();
  try {
    return await readMoments(supabaseAdmin(), userId, meetingId, ids, 0);
  } catch (err) {
    console.error(`loadOrgMeeting: moments: ${(err as Error).message}`);
    return new Map();
  }
}

/**
 * The structured summary (0085) for this viewer: all of it is drawn from what was said, so only
 * for who may read the transcript (transcript_visible, 0069); never a guest. Read with the service
 * role (the table is server-only) after that check; a failed read shows no panel.
 */
async function viewerSummary(userId: string, meetingId: string): Promise<StoredSummary | null> {
  try {
    if (!(await transcriptVisible(userId, meetingId))) return null;
    const { readStoredSummary } = await import("@/lib/summaries/rich");
    return await readStoredSummary(meetingId);
  } catch (err) {
    // Like the moments: a failed read shows no summary rather than failing the page.
    console.error(`loadOrgMeeting: summary: ${(err as Error).message}`.slice(0, 200));
    return null;
  }
}

/**
 * A guest's view (0067): the meeting row and its notes are readable through the guest policies
 * (guest_can_see_meeting: a live grant, never a private meeting); the förening's name comes with
 * the service role once that is proven. No people list: nothing is "mine", nothing to tick.
 */
async function loadGuestMeeting(
  db: SupabaseClient,
  userId: string,
  orgId: string,
  meeting: HomeMeeting & { ended_at?: string | null },
  and?: string,
): Promise<OrgMeetingPage | null> {
  const { data: grant, error } = await db.from("meeting_guests").select("revoked_at").eq("meeting_id", meeting.id).eq("user_id", userId).maybeSingle();
  if (error) throw new Error(`loadOrgMeeting: guest: ${error.message}`);
  if (!grant || (grant as { revoked_at: string | null }).revoked_at) return null;
  const [{ data: rows, error: e1 }, { data: org, error: e2 }] = await Promise.all([
    db.from("note_items").select("*").eq("meeting_id", meeting.id).order("position"),
    supabaseAdmin().from("orgs").select("id, name, kind").eq("id", orgId).maybeSingle(),
  ]);
  if (e1 || e2) throw new Error(`loadOrgMeeting: guest: ${(e1 ?? e2)!.message}`);
  if (!org || org.kind === "privat") return null;
  const page = buildOrgMeeting({ userId, org: { id: org.id, name: org.name }, meeting, role: "guest", rows: (rows ?? []) as HomeNoteRow[], people: [], and });
  const durationSeconds = await readMeetingSeconds(meeting);
  const aiSummary = await viewerSummary(userId, meeting.id);
  return { ...page, aiSummary, meeting: { ...page.meeting, durationSeconds }, org: { ...page.org, kind: org.kind as string }, docUrl: null, googleExport: null, guest: true, tasks: page.tasks.map((x) => ({ ...x, canTick: false })) };
}

/**
 * The page from rows already read as the user (pure): the loader above, and the MCP server's
 * get_meeting, which reads the same rows through its mcp_* functions (0060).
 */
export function buildOrgMeeting(input: {
  userId: string;
  org: { id: string; name: string };
  meeting: HomeMeeting & { ended_at?: string | null; google_export_status?: string | null; google_export_doc_id?: string | null; google_export_at?: string | null };
  role: string;
  rows: HomeNoteRow[];
  people: HomePerson[];
  /** Claude's progress on the tasks this meeting gave it (agent_task_status, 0065). */
  statuses?: AgentStatusRow[];
  /** 0069: the moments the viewer may follow (`meetingMoments`); none = no links. */
  moments?: Map<string, MomentLine[]>;
  /** "och" / "and", for a title made from the agenda (`meetingTitle`). */
  and?: string;
}): OrgMeetingPage {
  const saidAt = (id: string) => firstSourceMs(input.moments?.get(id));
  const { userId, org, role } = input;
  const orgId = org.id;
  const m = input.meeting;
  const meetingId = m.id;
  const member = { role };
  const all = input.rows;
  const shown = all.filter(
    (r) => !r.deleted_by_human && text(r.text) && !r.anchor?.startsWith("info.") && !isLegacyCheckin(m.agenda_roles, r.anchor),
  );
  const chain = (r: HomeNoteRow) => ({ ...r, kind: r.kind ?? null, done: r.done ?? false, copy_of: r.copy_of ?? null, carried_from_meeting: r.carried_from_meeting ?? null, carried_from_id: r.carried_from_id ?? null });
  const doneCopies = new Set(all.filter((r) => isCopy(r) && r.done).map((r) => r.copy_of ?? r.id.slice(0, -2)));
  const orgPeople = input.people;
  const me = myPersonIds(orgPeople, orgId, userId);
  const isAdmin = member.role === "admin";
  const open = countsMeeting(m);
  const statuses = new Map((input.statuses ?? []).map((s) => [statusKey(s.meeting_id, s.item_id), s]));
  const tasks: MeetingTask[] = shown
    .filter((r) => isTask(chain(r)))
    .map((r) => {
      const mine = isMine(r, orgPeople, me);
      const done = Boolean(r.done) || doneCopies.has(r.id);
      // A task the meeting gave Claude: its assigner (the runner) may tick it, like its owner.
      const agent = isAgentTask(r, orgPeople) ? agentState(done, statuses.get(statusKey(meetingId, r.id))) : undefined;
      const assigner = Boolean(agent) && m.started_by === userId;
      return {
        key: `n:${meetingId}:${r.id}`,
        kind: "note" as const,
        spaceId: orgId,
        spaceName: org.name,
        spaceKind: "forening" as const,
        meetingId,
        itemId: r.id,
        text: text(r.text)!,
        // A line a person edited in the Doc: its words are the truth, no fields. Edited in the app (0091): the row is.
        owner: r.locked && !r.edited_at ? null : text(r.owner),
        due: r.locked && !r.edited_at ? null : text(r.due),
        dueDate: r.due_date ?? null,
        doneWhen: r.locked && !r.edited_at ? null : text(r.done_when),
        contextName: null,
        done,
        meetingAt: m.started_at,
        position: r.position,
        mine,
        // The one tick rule (lib/document/rules.ts): a member of the org (never a guest).
        canTick: open && !done && mayTickTask({ mayEdit: role !== "guest", live: false, mine, assigner, isAdmin }),
        saidAtMs: saidAt(r.id),
        ...(!r.locked && r.owner_inferred && text(r.owner) === text(r.owner_inferred) ? { ownerFromSpeech: true } : {}),
        ...(agent ? { agent } : {}),
      };
    });
  return {
    org: { id: org.id, name: org.name },
    meeting: {
      id: m.id,
      startedAt: m.started_at,
      status: m.status,
      // THE title (lib/meetings/title.ts), as the Möten list shows it, for every viewer and the guest.
      title: meetingTitle(m as HomeMeeting & TitleSource, input.and ?? "och"),
      isTest: Boolean(m.is_test),
      endedAt: m.ended_at ?? null,
    },
    decisions: shown.filter((r) => isDecision(chain(r))).map((r) => text(r.text)!),
    decisionItems: shown.filter((r) => isDecision(chain(r))).map((r) => ({ itemId: r.id, text: text(r.text)!, saidAtMs: saidAt(r.id) })),
    attendees: shown.filter((r) => r.section === "attendees").map((r) => text(r.text)!),
    tasks,
    isAdmin,
    docUrl: m.doc_id ? docUrl(m.doc_id) : null,
    googleExport: (() => {
      // A stale pending (an attempt that died) is a failed one: the page offers "Försök igen".
      const state = exportState(m);
      return state === "done" && m.google_export_doc_id ? { status: "done" as const, url: docUrl(m.google_export_doc_id) } : state === "failed" ? { status: "failed" as const, url: null } : null;
    })(),
    canDelete: role !== "guest" && meetingDeleteState({ status: m.status as MeetingStatus, started_by: m.started_by ?? null }, { isAdmin, userId }) === "allowed",
  };
}
