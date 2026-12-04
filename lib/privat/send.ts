import "server-only";
import { logEvent } from "@/lib/db/events";
import { localeForUser } from "@/lib/i18n/user-locale";
import type { NoteItemRow, SummaryState } from "@/lib/db/types";
import { sendUserMailDetailed } from "@/lib/email/prefs";
import { emailPrefsUrl, listUnsubscribeHeaders } from "@/lib/email/token";
import type { Mailer } from "@/lib/mail";
import { claudeAllowed } from "@/lib/notes/oneshot";
import { appOrigin } from "@/lib/origin";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { formatTimestamp } from "@/lib/docs/transcript";
import { NO_VOICES } from "@/lib/voice/lines";
import { loadMeetingVoices } from "@/lib/voice/read";
import { loadCallPeople } from "@/lib/names/channels";
import { renderPrivatEmail } from "./email";
import { isUserOwner } from "./owner";
import type { PrivatLocale } from "./format";
import { doneTaskIds, sinceLast, taskKeys, type OpenTask, type SinceLastItem } from "./since-last";
import { summarizePrivat, type PrivatSummaryAnswer, type SummarizeFn } from "./summary";
import { inLegacyCheckinSpan, legacyCheckinSpan } from "@/lib/meetings/legacy-checkin";

// After a Privat recording is done: one Claude summary, stored (private_summaries + the context's
// tasks, "Sedan sist" ticks), then one e-mail to the recorder through the e-mail gate (category
// private_summary). Called from lib/summaries/send.ts for meetings of a Privat space, so the end
// hook and the 5-minute cron reach it exactly like the förening summary.
//
// Never twice, never paying twice:
// - the meeting is claimed first (summary_state null → sending; 0037);
// - the summary row is written once (save_private_summary: a second write changes nothing), and a
//   resumed run with a stored summary never calls Claude again;
// - the Claude call is counted (summary_attempts) and leased (summary_lease_until) before it is
//   made, so a concurrent run (the cron during the end hook) skips it: at most 3, then 'failed';
//   a spend stop (KILL_SWITCH, daily cap) is not an attempt: the meeting waits for the cron;
// - the mail is claimed (mail_claimed_at) before the mailer is called.
// Logs and events hold counts only, never content or addresses.

export interface PrivatSummaryDeps {
  mailer: Mailer;
  now(): Date;
  summarize?: SummarizeFn;
}

export const MAX_SUMMARY_ATTEMPTS = 3;
/** Don't start the Claude call with less time than this before the caller's deadline. */
const MIN_CALL_MS = 40_000;
const CALL_TIMEOUT_MS = 90_000;
/** How long a counted attempt holds the meeting: the call's timeout plus room to store it. */
const LEASE_MS = CALL_TIMEOUT_MS + 60_000;
/** Open tasks and earlier decisions given to Claude, at most. */
const MAX_OPEN_TASKS = 30;
const RECENT_SUMMARIES = 3;
/** Earlier recordings in the context looked at for open tasks and decisions. */
const EARLIER_MEETINGS = 200;
/** E-mail sends tried before the summary is given up as `failed` (each a definite non-send). */
export const MAX_MAIL_ATTEMPTS = 3;

function must<T>(what: string, res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new Error(`privat summary: ${what}: ${res.error.message}`);
  return res.data;
}

interface MeetingForPrivat {
  id: string;
  org_id: string;
  status: string;
  is_test: boolean | null;
  started_at: string;
  started_by: string | null;
  context_id: string | null;
  summary_state: SummaryState | null;
  summary_attempts: number | null;
  summary_lease_until: string | null;
}

/**
 * The live notes as lines for the prompt. A topic-led recording's "Att göra" copies (`<id>-t`,
 * copy_of) repeat its tasks: each task is sent once.
 */
export function notesLines(rows: (Pick<NoteItemRow, "section" | "text" | "owner" | "due" | "deleted_by_human"> & Partial<Pick<NoteItemRow, "id" | "copy_of">>)[]): string[] {
  const label: Record<string, string> = { decision: "Decision", action: "Task", note: "Note", now: "Current topic", attendees: "Present" };
  return rows
    .filter((r) => !r.deleted_by_human && r.text.trim() && !r.copy_of && !r.id?.endsWith("-t"))
    .map((r) => `${label[r.section] ?? r.section}${r.owner ? ` (${r.owner})` : ""}: ${r.text}${r.due ? ` (${r.due})` : ""}`);
}

/**
 * A meeting's transcript lines, every line sent to the notes engine (written to a Doc or not), named
 * by Röster and the speaker map. Also used by lib/summaries/rich.ts. `skip` (LEGACY): an old
 * meeting's stored Må-runda window (`checkin_window`, lib/meetings/legacy-checkin.ts); a line that
 * starts inside it is left out, like transcript_moment_lines (0069).
 */
export async function meetingTranscript(
  meetingId: string,
  opts: { skip?: unknown } = {},
): Promise<import("@/lib/meetings/tick").SpokenLine[]> {
  // Loaded lazily: lib/meetings/tick imports the summary sender (end hook).
  const { spokenLines } = await import("@/lib/meetings/tick");
  const db = supabaseAdmin();
  const hidden = legacyCheckinSpan(opts.skip);
  // A video call (0097): each line's side names it (the column is read only for a call).
  const call = (must("meeting", await db.from("meetings").select("capture_source").eq("id", meetingId).maybeSingle()) as { capture_source?: string | null } | null)?.capture_source === "call";
  const segments: import("@/lib/meetings/tick").SegmentRead[] = [];
  for (let from = 0; ; from += 1000) {
    const page = must(
      "segments",
      await db
        .from("segments")
        .select(`el_session_id, segment_index, run_index, speaker, text, start_ms, end_ms, tick_no, wall_start_at${call ? ", channel" : ""}`)
        .eq("meeting_id", meetingId)
        .not("tick_no", "is", null)
        .order("tick_no")
        .order("el_session_id")
        .order("segment_index")
        .order("run_index")
        .range(from, from + 999),
    ) as unknown as import("@/lib/meetings/tick").SegmentRead[];
    // Every line, written to the Doc or not (a Privat meeting has none).
    segments.push(...page.map((s) => ({ ...s, start_ms: Number(s.start_ms), end_ms: Number(s.end_ms ?? s.start_ms), transcript_written_at: null })).filter((s) => !inLegacyCheckinSpan(hidden, s.start_ms)));
    if (page.length < 1000) break;
  }
  if (!segments.length) return [];
  const [sessions, speakers, meeting] = await Promise.all([
    db.from("el_sessions").select("id, started_at").eq("meeting_id", meetingId),
    db.from("speaker_map").select("el_session_id, speaker_label, display_name, person_id, merged_into_label, needs_confirm, named_by, split, voice_off").eq("meeting_id", meetingId),
    db.from("meetings").select("started_at").eq("id", meetingId).maybeSingle(),
  ]);
  const startedAt = (must("meeting", meeting) as { started_at: string } | null)?.started_at;
  // Röster: the recorder's own recognised voice names their lines.
  const [heard, sides] = await Promise.all([
    startedAt ? loadMeetingVoices(meetingId, startedAt, segments) : Promise.resolve(NO_VOICES),
    call ? loadCallPeople(meetingId) : Promise.resolve(null),
  ]);
  const voices = sides ? { ...heard, call: sides } : heard;
  return spokenLines(segments, must("sessions", sessions) as never, must("speakers", speakers) as never, voices);
}

/** A transcript line as the prompts read it: "[00:01:05] Anna: …". */
export const promptLine = (l: { atMs: number; speaker: string; text: string }) => `[${formatTimestamp(l.atMs)}] ${l.speaker}: ${l.text.replace(/\s*\n\s*/g, " ").trim()}`;

async function transcriptFor(meetingId: string): Promise<string[]> {
  return (await meetingTranscript(meetingId)).map(promptLine);
}

/** Close the claim with an outcome (from null or from `sending`). False: someone else did. */
async function close(m: MeetingForPrivat, state: SummaryState, now: Date): Promise<boolean> {
  const q = supabaseAdmin().from("meetings").update({ summary_state: state, summary_at: now.toISOString() }).eq("id", m.id).eq("status", "done");
  const rows = must("close", await (m.summary_state === null ? q.is("summary_state", null) : q.eq("summary_state", "sending")).select("id")) as unknown[];
  return rows.length > 0;
}

export interface PrivatSummaryResult {
  state: SummaryState;
  sent: number;
  failed: number;
}

/**
 * Handle one Privat meeting's summary. Null when there is nothing to do (not done, handled, or
 * another run claimed it). `sending`: left for the cron (spend stop, too little time, a failed
 * call under the attempt cap, a mail check that couldn't be answered).
 */
export async function sendPrivatSummary(
  meetingId: string,
  deps: PrivatSummaryDeps,
  opts: { deadlineAt?: Date } = {},
): Promise<PrivatSummaryResult | null> {
  const db = supabaseAdmin();
  const m = must(
    "meeting",
    await db
      .from("meetings")
      .select("id, org_id, status, is_test, started_at, started_by, context_id, summary_state, summary_attempts, summary_lease_until")
      .eq("id", meetingId)
      .maybeSingle(),
  ) as MeetingForPrivat | null;
  if (!m || m.status !== "done") return null;
  if (m.summary_state !== null && m.summary_state !== "sending") return null;
  const now = deps.now();
  const left = () => (opts.deadlineAt ? opts.deadlineAt.getTime() - deps.now().getTime() : Infinity);

  const finish = async (state: SummaryState, detail: Record<string, unknown> = {}): Promise<PrivatSummaryResult | null> => {
    if (!(await close(m, state, now))) return null;
    await logEvent(m.id, "summary", { state, privat: true, ...detail });
    return { state, sent: detail.sent === 1 ? 1 : 0, failed: detail.failed === 1 ? 1 : 0 };
  };
  if (m.is_test) return finish("test");
  if (!m.context_id || !m.started_by) return finish("none");

  if (m.summary_state === null) {
    const claimed = must(
      "claim",
      await db.from("meetings").update({ summary_state: "sending", summary_at: now.toISOString() }).eq("id", m.id).eq("status", "done").is("summary_state", null).select("id"),
    ) as unknown[];
    if (!claimed.length) return null;
    m.summary_state = "sending";
  }

  const stored = must("stored", await db.from("private_summaries").select("meeting_id").eq("meeting_id", m.id).maybeSingle()) as unknown;
  const locale: PrivatLocale = await localeForUser(m.started_by, db);

  if (!stored) {
    // Another run's Claude call is out (the end hook while the cron sweeps): never a second one.
    if (m.summary_lease_until && Date.parse(m.summary_lease_until) > now.getTime()) return null;
    // "Sedan sist" and the earlier decisions come only from recordings started before this one
    // (a summary the cron writes late must not see what later recordings said).
    const earlier = (
      must(
        "earlier",
        await db
          .from("meetings")
          .select("id")
          .eq("context_id", m.context_id)
          .neq("id", m.id)
          .lt("started_at", m.started_at)
          .order("started_at", { ascending: false })
          .limit(EARLIER_MEETINGS),
      ) as { id: string }[]
    ).map((r) => r.id);
    const [contextRes, notesRes, openRes, recentRes] = await Promise.all([
      db.from("contexts").select("name").eq("id", m.context_id).maybeSingle(),
      db.from("note_items").select("id, copy_of, section, text, owner, due, deleted_by_human, position").eq("meeting_id", m.id).order("section").order("position"),
      !earlier.length
        ? Promise.resolve({ data: [], error: null })
        : db
        .from("context_tasks")
        .select("id, text, owner, created_at, position")
        .eq("context_id", m.context_id)
        .eq("done", false)
        .in("meeting_id", earlier)
        .order("created_at", { ascending: false })
        .limit(MAX_OPEN_TASKS),
      !earlier.length
        ? Promise.resolve({ data: [], error: null })
        : db
        .from("private_summaries")
        .select("decisions, created_at")
        .in("meeting_id", earlier)
        .order("created_at", { ascending: false })
        .limit(RECENT_SUMMARIES),
    ]);
    const context = must("context", contextRes) as { name: string } | null;
    if (!context) return finish("none");
    const notes = notesLines(must("notes", notesRes) as NoteItemRow[]).filter((l) => !l.startsWith("Current topic"));
    const transcript = await transcriptFor(m.id);
    if (!notes.length && !transcript.length) return finish("no_notes");

    // Spend and time first: neither is an attempt, the cron tries again.
    if (left() < MIN_CALL_MS) return { state: "sending", sent: 0, failed: 0 };
    if (!(await claudeAllowed().catch(() => false))) {
      await logEvent(m.id, "summary", { state: "sending", privat: true, waiting: "spend" });
      return { state: "sending", sent: 0, failed: 0 };
    }
    const attempts = m.summary_attempts ?? 0;
    if (attempts >= MAX_SUMMARY_ATTEMPTS) return finish("failed", { attempts });
    const counted = must(
      "attempt",
      await db
        .from("meetings")
        .update({ summary_attempts: attempts + 1, summary_lease_until: new Date(deps.now().getTime() + LEASE_MS).toISOString() })
        .eq("id", m.id)
        .eq("summary_attempts", attempts)
        .select("id"),
    ) as unknown[];
    if (!counted.length) return null; // another run is on it

    const keyed = taskKeys(must("open tasks", openRes) as OpenTask[]);
    const recentDecisions = (must("recent", recentRes) as { decisions: string[] }[]).flatMap((r) => r.decisions);
    const previousMeetingId = earlier[0] ?? null;
    const user = await db.auth.admin.getUserById(m.started_by);
    const meta = (user.data.user?.user_metadata ?? {}) as { full_name?: unknown; name?: unknown };
    const userName = typeof meta.full_name === "string" ? meta.full_name : typeof meta.name === "string" ? meta.name : null;

    const summarize = deps.summarize ?? summarizePrivat();
    const res = await summarize(
      {
        locale,
        contextName: context.name,
        userName,
        startedAt: m.started_at,
        notes,
        transcript,
        openTasks: keyed.map((k) => ({ key: k.key, text: k.task.text, owner: k.task.owner, since: k.task.created_at })),
        recentDecisions,
      },
      { orgId: m.org_id, timeoutMs: Math.min(CALL_TIMEOUT_MS, left() - 15_000) },
    );
    if (!res.ok) {
      // Free the lease: the cron's next sweep may try again (up to the cap).
      must("lease", await db.from("meetings").update({ summary_lease_until: null }).eq("id", m.id));
      await logEvent(m.id, "summary", { state: "sending", privat: true, attempt: attempts + 1, error: res.reason });
      if (res.reason === "spend") {
        // Stopped by the spend gate before any call: not one of the attempts.
        must("refund", await db.from("meetings").update({ summary_attempts: attempts }).eq("id", m.id).eq("summary_attempts", attempts + 1));
        return { state: "sending", sent: 0, failed: 0 };
      }
      return attempts + 1 >= MAX_SUMMARY_ATTEMPTS ? finish("failed", { attempts: attempts + 1 }) : { state: "sending", sent: 0, failed: 0 };
    }
    const since = sinceLast(keyed, res.value.previous);
    await saveSummary(m.id, res.value, since, previousMeetingId, locale, userName);
  }

  return mailSummary(m, deps, locale, finish);
}

/** A task's stored text: the due date kept as " (fredag)", the text cut first so both fit in 500. */
export function taskTextWithDue(text: string, due: string | null, max = 500): string {
  if (!due) return text.slice(0, max);
  const suffix = ` (${due.slice(0, 100)})`;
  return `${text.slice(0, Math.max(1, max - suffix.length)).trimEnd()}${suffix}`;
}

/**
 * The tasks save_private_summary stores: due kept in the text, and whether the task is the user's
 * (0080). The user's own task keeps no owner text (`mine` says it), so their own name never shows
 * after it ("Sedan sist", the context's list); someone else's keeps the name.
 */
export function privatTaskRows(tasks: PrivatSummaryAnswer["tasks"], userName: string | null): { text: string; owner: string | null; mine: boolean }[] {
  return tasks.map((t) => {
    const mine = isUserOwner(t.owner, userName);
    return { text: taskTextWithDue(t.text, t.due), owner: mine ? null : t.owner?.trim() || null, mine };
  });
}

async function saveSummary(
  meetingId: string,
  a: PrivatSummaryAnswer,
  since: SinceLastItem[],
  previousMeetingId: string | null,
  locale: PrivatLocale,
  userName: string | null,
) {
  must(
    "save",
    await supabaseAdmin().rpc("save_private_summary", {
      p_meeting_id: meetingId,
      p_summary: {
        summary: a.summary,
        decisions: a.decisions,
        facts: a.facts,
        questions: a.questions,
        people: a.people,
        topics: a.topics,
        since_last: since,
        previous_meeting_id: previousMeetingId,
        locale,
      },
      // Due dates are kept in the task text ("(fredag)") so the list shows them.
      // "mine" (0080): only the user's own tasks reach Mina uppgifter; unowned ones stay on the page.
      p_tasks: privatTaskRows(a.tasks, userName),
      p_done_task_ids: doneTaskIds(since),
    }),
  );
}

async function mailSummary(
  m: MeetingForPrivat,
  deps: PrivatSummaryDeps,
  locale: PrivatLocale,
  finish: (state: SummaryState, detail?: Record<string, unknown>) => Promise<PrivatSummaryResult | null>,
): Promise<PrivatSummaryResult | null> {
  const db = supabaseAdmin();
  // The mail once: claimed (and counted) before the mailer is called. A definite non-send frees
  // the claim again below, so the cron retries it.
  const unclaimed = must("mail state", await db.from("private_summaries").select("mail_attempts").eq("meeting_id", m.id).is("mail_claimed_at", null).maybeSingle()) as {
    mail_attempts: number;
  } | null;
  const mailAttempts = unclaimed?.mail_attempts ?? 0;
  const claimed = (unclaimed
    ? must(
        "mail claim",
        await db
          .from("private_summaries")
          .update({ mail_claimed_at: deps.now().toISOString(), mail_attempts: mailAttempts + 1 })
          .eq("meeting_id", m.id)
          .is("mail_claimed_at", null)
          .eq("mail_attempts", mailAttempts)
          .select("*"),
      )
    : []) as {
    summary: string;
    decisions: string[];
    facts: string[];
    questions: string[];
    since_last: SinceLastItem[];
    locale: PrivatLocale;
  }[];
  if (!claimed.length) {
    // Claimed by another run (it finishes the state) or by one that died mid-send: never mail twice.
    const row = must("mail row", await db.from("private_summaries").select("mail_claimed_at, mailed").eq("meeting_id", m.id).maybeSingle()) as {
      mail_claimed_at: string | null;
      mailed: boolean | null;
    } | null;
    return row?.mail_claimed_at && row.mailed === null && Date.parse(row.mail_claimed_at) > deps.now().getTime() - 10 * 60_000
      ? null
      : finish("sent", { recipients: 1, resumed: true });
  }
  const s = claimed[0];

  const user = await db.auth.admin.getUserById(m.started_by!);
  const email = user.data.user?.email ?? null;
  if (!email) {
    must("mail none", await db.from("private_summaries").update({ mailed: false }).eq("meeting_id", m.id));
    return finish("none");
  }
  const [contextRes, tasksRes] = await Promise.all([
    db.from("contexts").select("name").eq("id", m.context_id!).maybeSingle(),
    db.from("context_tasks").select("text, owner, position, mine").eq("meeting_id", m.id).order("position"),
  ]);
  const context = must("mail context", contextRes) as { name: string } | null;
  const tasks = must("mail tasks", tasksRes) as { text: string; owner: string | null; mine: boolean }[];
  const origin = appOrigin();
  const mail = renderPrivatEmail({
    locale: s.locale ?? locale,
    contextName: context?.name ?? "Privat",
    startedAt: m.started_at,
    content: {
      summary: s.summary,
      decisions: s.decisions,
      facts: s.facts,
      tasks: tasks.map((t) => ({ text: t.text, owner: t.owner, due: null, mine: t.mine === true })),
      questions: s.questions,
      sinceLast: s.since_last,
    },
    meetingHref: `${origin}/privat/mote/${m.id}`,
    unsubscribeHref: emailPrefsUrl(email, "private_summary", origin),
  });
  const result = await sendUserMailDetailed(
    deps.mailer,
    { userId: m.started_by, email },
    "private_summary",
    { subject: mail.subject, text: mail.text, html: mail.html, headers: listUnsubscribeHeaders(email, "private_summary", origin) },
    db,
  );
  if (result === "failed") {
    // Nothing went out (the preference check couldn't be answered, or the provider refused).
    const attempt = mailAttempts + 1;
    if (attempt < MAX_MAIL_ATTEMPTS) {
      must("mail unclaim", await db.from("private_summaries").update({ mail_claimed_at: null }).eq("meeting_id", m.id));
      await logEvent(m.id, "summary", { state: "sending", privat: true, mailAttempt: attempt, mail: "failed" });
      return { state: "sending", sent: 0, failed: 1 };
    }
    must("mailed", await db.from("private_summaries").update({ mailed: false }).eq("meeting_id", m.id));
    console.error(`privat summary ${m.id}: e-mail not sent after ${attempt} attempts`);
    return finish("failed", { recipients: 1, sent: 0, failed: 1, mailAttempts: attempt });
  }
  // "uncertain" (a timeout or 5xx: it may have gone out) is not retried: never twice.
  const ok = result === "sent";
  must("mailed", await db.from("private_summaries").update({ mailed: result === "uncertain" ? null : ok }).eq("meeting_id", m.id));
  return finish("sent", {
    recipients: 1,
    sent: ok ? 1 : 0,
    ...(result === "uncertain" ? { uncertain: 1 } : {}),
    ...(result === "opted_out" || result === "invalid" ? { optedOut: 1 } : {}),
  });
}
