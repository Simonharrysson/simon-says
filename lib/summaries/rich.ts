import "server-only";
import type { ItemRole } from "@/lib/db/types";
import type { Locale } from "@/lib/i18n/config";
import { localeForUser } from "@/lib/i18n/user-locale";
import { translator } from "@/lib/i18n/translator";
import { readMeetingSeconds } from "@/lib/meetings/duration";
import { claudeAllowed } from "@/lib/notes/oneshot";
import { meetingTranscript, promptLine } from "@/lib/privat/send";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { parseStoredSummary, withNoteOwners, summarizeMeeting, talkShares, toStored, type StoredSummary, type SummarizeMeetingFn } from "./ai";
import { promptNotes, type SummaryItem } from "./content";
import { explicitGoals } from "./goals";

// The structured summary of a förening's or Företag's meeting (0085), made once when the summary
// e-mails are handled (lib/summaries/send.ts) and stored in meeting_ai_summaries (server-only). Never blocks the
// e-mails: anything short of a stored summary is "none" and the notes-only e-mail goes out.
//
// At most one Claude call per meeting, like Privat (0045): the call is counted (summary_attempts
// 0 → 1) and leased (summary_lease_until) before it is made. While another run's call is out the
// answer is "wait" (the caller returns; the cron comes back). One attempt only: a run that finds
// an attempt but no summary sends the notes-only e-mail, so everyone gets the same layout.
// Not for a test meeting or a Privat möte (unchanged). Never logs content; the outcome goes on the
// meeting's one summary event (send.ts).

/**
 * `ai`: what this run's call came to ("ok", "spend", "request", …), for the meeting's one summary
 * event (send.ts adds it); absent when this run made no call.
 */
export type RichSummaryResult = { status: "ready"; summary: StoredSummary; ai?: string } | { status: "none"; reason: string; ai?: string } | { status: "wait" };

/** Don't start the call with less time than this before the caller's deadline. */
export const RICH_MIN_CALL_MS = 60_000;
const CALL_TIMEOUT_MS = 90_000;
/** After this long past the meeting's end, no more waiting for time to make the call. */
export const RICH_MAX_WAIT_MS = 30 * 60_000;
/** How long a counted attempt holds the meeting: the call's timeout plus room to store it. */
const LEASE_MS = CALL_TIMEOUT_MS + 60_000;

export interface RichSummaryContext {
  meeting: { id: string; org_id: string; started_at: string; started_by: string | null; private?: boolean | null; is_test?: boolean | null; agenda_roles: Record<string, ItemRole> | null };
  orgName: string;
  items: SummaryItem[];
  /** Names of the people present, for the prompt (owners resolve to these). */
  presentNames: string[];
}

interface Row {
  summary_attempts: number | null;
  summary_lease_until: string | null;
  /** LEGACY (0023): an old meeting's Må-runda window, left out of the transcript. */
  checkin_window: unknown;
  ended_at: string | null;
}

/** The stored summary of a meeting, or null (also when the column isn't there yet). */
export async function readStoredSummary(meetingId: string): Promise<StoredSummary | null> {
  // Server-only table (0085): the service role reads it; a database without it has none.
  const res = await supabaseAdmin().from("meeting_ai_summaries").select("summary").eq("meeting_id", meetingId).maybeSingle();
  return res.error ? null : parseStoredSummary((res.data as { summary?: unknown } | null)?.summary);
}

export async function richSummary(
  ctx: RichSummaryContext,
  deps: { now(): Date; summarizeMeeting?: SummarizeMeetingFn },
  left: () => number,
): Promise<RichSummaryResult> {
  const m = ctx.meeting;
  if (m.is_test || m.private) return { status: "none", reason: "scope" };
  const db = supabaseAdmin();
  // Read on its own: a database without 0085 only loses the summary (never the e-mails).
  const [res, storedRes] = await Promise.all([
    db.from("meetings").select("summary_attempts, summary_lease_until, checkin_window, ended_at").eq("id", m.id).maybeSingle(),
    db.from("meeting_ai_summaries").select("summary").eq("meeting_id", m.id).maybeSingle(),
  ]);
  if (res.error || !res.data || storedRes.error) return { status: "none", reason: "table" };
  const row = res.data as Row;
  const stored = parseStoredSummary((storedRes.data as { summary?: unknown } | null)?.summary);
  if (stored) return { status: "ready", summary: stored };
  const now = deps.now();
  if ((row.summary_attempts ?? 0) >= 1) {
    return row.summary_lease_until && Date.parse(row.summary_lease_until) > now.getTime() ? { status: "wait" } : { status: "none", reason: "attempted" };
  }

  // Nothing was transcribed: nothing to summarize (a cheap count; the transcript is loaded below).
  const said = await db.from("segments").select("meeting_id", { count: "exact", head: true }).eq("meeting_id", m.id).not("tick_no", "is", null);
  if (said.error || !said.count) return { status: "none", reason: "no_transcript" };
  // Too little time: the cron comes back, but never for long (the e-mails must not wait on it).
  if (left() < RICH_MIN_CALL_MS) {
    return row.ended_at && now.getTime() - Date.parse(row.ended_at) > RICH_MAX_WAIT_MS ? { status: "none", reason: "late" } : { status: "wait" };
  }
  const lines = await meetingTranscript(m.id, { skip: row.checkin_window });
  if (!lines.length) return { status: "none", reason: "no_transcript" };
  if (!(await claudeAllowed().catch(() => false))) return { status: "none", reason: "spend", ai: "spend" };
  const counted = await db
    .from("meetings")
    .update({ summary_attempts: 1, summary_lease_until: new Date(now.getTime() + LEASE_MS).toISOString() })
    .eq("id", m.id)
    .eq("summary_attempts", 0)
    .select("id");
  if (counted.error) return { status: "none", reason: "claim" };
  if (!(counted.data as unknown[]).length) return { status: "wait" }; // another run is on it

  const locale: Locale = await localeForUser(m.started_by, db);
  const durationSeconds = await readMeetingSeconds({ id: m.id, started_at: m.started_at, ended_at: row.ended_at }).catch(() => null);
  const named = [...new Set(lines.filter((l) => l.named).map((l) => l.speaker))];
  const summarize = deps.summarizeMeeting ?? summarizeMeeting();
  const transcript = lines.map(promptLine);
  const answer = await summarize(
    {
      locale,
      orgName: ctx.orgName,
      startedAt: m.started_at,
      durationSeconds,
      people: [...new Set([...ctx.presentNames, ...named])],
      notes: promptNotes(ctx.items, m.agenda_roles),
      transcript,
    },
    { orgId: m.org_id, timeoutMs: Math.max(10_000, Math.min(CALL_TIMEOUT_MS, left() - 30_000)) },
  );
  if (!answer.ok) {
    await db.from("meetings").update({ summary_lease_until: null }).eq("id", m.id);
    return { status: "none", reason: answer.reason, ai: answer.reason };
  }
  const tasks = ctx.items.filter((i) => (i.kind === "task" || (i.kind == null && i.section === "action")) && !i.deleted_by_human && !i.copy_of && !i.id.endsWith("-t"));
  const summary = toStored(withNoteOwners(answer.value, tasks), { locale, talk: talkShares(lines, translator(locale)("emails.summary.rich.talkOthers")), durationSeconds, now: deps.now() });
  const saved = await db.from("meeting_ai_summaries").upsert({ meeting_id: m.id, summary }, { onConflict: "meeting_id", ignoreDuplicates: true });
  await db.from("meetings").update({ summary_lease_until: null }).eq("id", m.id);
  if (saved.error) {
    console.error(`summary ${m.id}: store: ${saved.error.message}`.slice(0, 300));
    return { status: "none", reason: "store", ai: "store" };
  }
  await suggestGoals(m.id, explicitGoals(answer.value.goals ?? [], transcript));
  return { status: "ready", summary, ai: "ok" };
}

/**
 * The goals someone explicitly named in the meeting become suggestions for the org's admins
 * with the line that was said (0095 add_goal_suggestions: skips existing and dismissed goals). Best effort: never blocks the
 * e-mails, never a second call; a database without 0095 only loses the suggestions. Logs counts only.
 */
async function suggestGoals(meetingId: string, goals: { title: string; quote: string }[]): Promise<void> {
  if (!goals.length) return;
  try {
    const { data, error } = await supabaseAdmin().rpc("add_goal_suggestions", { p_meeting_id: meetingId, p_goals: goals });
    if (error) console.error(`summary ${meetingId}: goal suggestions: ${error.code ?? error.message}`.slice(0, 300));
    else console.info(`summary ${meetingId}: ${Number(data) || 0} goal suggestion(s)`);
  } catch (e) {
    console.error(`summary ${meetingId}: goal suggestions: ${(e as Error).message}`.slice(0, 300));
  }
}
