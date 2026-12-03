import "server-only";
import { logEvent } from "@/lib/db/events";
import { orgMemberList } from "@/lib/db/members";
import type { ItemRole, SummaryMode, SummaryState } from "@/lib/db/types";
import type { Mailer } from "@/lib/mail";
import { checkEmailGate, sendUserMail } from "@/lib/email/prefs";
import { emailPrefsUrl, listUnsubscribeHeaders } from "@/lib/email/token";
import { appOrigin } from "@/lib/origin";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { docUrl } from "@/lib/ui/meetings";
import { stockholmDay, taskMode } from "@/lib/notes/tasks";
import { hasOwnNotes, summaryContent, type SummaryItem } from "./content";
import { defaultLocale, type Locale } from "@/lib/i18n/config";
import { translator } from "@/lib/i18n/translator";
import { meetingTitle, type TitleSource } from "@/lib/meetings/title";
import { localeForEmail, localesForUsers } from "@/lib/i18n/user-locale";
import { renderSummaryEmail } from "./email";
import { renderRichSummaryEmail } from "./rich-email";
import { richSummary, type RichSummaryResult } from "./rich";
import type { SummarizeMeetingFn, StoredSummary } from "./ai";
import { transcriptVisible } from "./visibility";
import { parseMeetingEvent } from "@/lib/calendar/events";
import { sendPrivatSummary } from "@/lib/privat/send";
import { viewerPeople } from "@/lib/foretag/audience";
import { foretagScope, foretagSummaryPeople, holdCrossingTasks } from "@/lib/foretag/summary";
import { hasTree } from "@/lib/foretag/tree";
import { viewerIds } from "@/lib/db/foretag";
import type { SummarizeFn } from "@/lib/privat/summary";
import { presentPeople, summaryRecipients, type Recipient, type SummaryPerson, type SummarySpeaker } from "./recipients";
import { inviteAddresses, queueMeetingInvites, sendPendingInvites, trySendMeetingInvites } from "@/lib/growth/send";

// Sends a finished meeting's summary e-mails (migration 0037). Called after the end sets the
// meeting `done` (lib/meetings/tick.ts finishMeeting) and by the 5-minute cron for whatever that
// missed (a Doc that was paused at the end gets its final pass later; a crashed send).
//
// Never twice: the meeting is claimed first (summary_state null → `sending`, or straight to its
// outcome when there is nobody to mail), and every recipient gets a ledger row
// (meeting_summary_sends) BEFORE the mailer is called, so a resumed run never mails anyone again.
// The loop stops cleanly before the caller's deadline and leaves the meeting `sending`; the cron
// resumes it (also one whose function was killed mid-loop) and only then marks it `sent`. A send
// that failed is not retried (at most once, by design: the mailer also reports a timeout as a
// failure, and the mail may have gone out).
// Logs and the meeting event hold counts only: no addresses, names or note text.

export interface SummaryDeps {
  mailer: Mailer;
  now(): Date;
  /** Between two e-mails (Resend allows a few requests per second per team). Default: a real wait. */
  sleep?(ms: number): Promise<void>;
  /** A Privat recording's Claude summary (tests replace it); default: the real call. */
  summarize?: SummarizeFn;
  /** A förening's or Företag's structured summary (0085; tests replace it); default: the real call. */
  summarizeMeeting?: SummarizeMeetingFn;
}

/** Pause between two e-mails of one meeting: stays under Resend's default rate limit. */
export const SEND_GAP_MS = 600;
/** Don't start another e-mail with less time than this before the caller's deadline. */
export const SUMMARY_MIN_LEFT_MS = 15_000;

export interface SummaryResult {
  state: SummaryState;
  sent: number;
  failed: number;
}

/** How long after its end a meeting is still picked up by the sweep. */
export const SUMMARY_SWEEP_WINDOW_MS = 48 * 3600 * 1000;

function must<T>(what: string, res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data;
}

interface MeetingForSummary {
  id: string;
  org_id: string;
  status: string;
  is_test: boolean | null;
  /** Null: no Google Doc ("Ladda upp", 0074, or a Doc-less Privat recording). */
  doc_id: string | null;
  doc_paused_at: string | null;
  started_at: string;
  started_by: string | null;
  agenda_roles: Record<string, ItemRole> | null;
  /** Its title sources (0028, 0048; calendar_event read on its own): THE title, lib/meetings/title.ts. */
  agenda_labels?: Record<string, string> | null;
  title?: string | null;
  calendar_event?: unknown;
  summary_state: SummaryState | null;
  /** 0050: a Privat möte (starter + attendees + admins), in any org with or once with groups. */
  private?: boolean | null;
}

/**
 * The e-mail for one recipient: the structured summary's layout (0085) when the meeting has one,
 * else the notes-only e-mail. Shared with fallback.ts.
 */
export function renderForRecipient(o: {
  rich: StoredSummary | null;
  /** The recipient may read the transcript (transcript_visible): else the notes-only e-mail. */
  canSeeTranscript: boolean;
  locale: Locale;
  orgName: string;
  /** With its title sources (title, calendar_event, agenda_labels) when read: THE title (lib/meetings/title.ts). */
  meeting: { id: string; org_id: string; started_at: string; agenda_roles: Record<string, ItemRole> | null } & Omit<TitleSource, "agenda_roles">;
  recipient: Pick<Recipient, "userId" | "missed"> & { person: SummaryPerson };
  people: SummaryPerson[];
  items: SummaryItem[];
  access: { href: string; note: string | null };
  origin: string;
  isAdmin: boolean;
  unsubscribeHref: string;
  today: string;
  requireFields: boolean;
}) {
  const settingsHref = o.isAdmin ? `${o.origin}/orgs/${o.meeting.org_id}/installningar#sammanfattning` : null;
  // The meeting's one title, the same in both e-mails as on its page (never the AI summary's).
  const title = meetingTitle(o.meeting, translator(o.locale)("org.titleAnd"));
  // Everything in the structured summary comes from what was said: only for who may read the
  // transcript (transcript_visible, 0069). Everyone else gets the notes-only e-mail.
  if (o.rich && o.canSeeTranscript) {
    const meetingHref = o.recipient.userId ? `${o.origin}/orgs/${o.meeting.org_id}/mote/${o.meeting.id}` : null;
    return renderRichSummaryEmail({
      locale: o.locale,
      orgName: o.orgName,
      startedAt: o.meeting.started_at,
      meetingTitle: title,
      summary: o.rich,
      recipient: o.recipient.person,
      people: o.people,
      // Never the same page twice: without a Doc the access link is the meeting page.
      docHref: o.access.href === meetingHref ? null : o.access.href,
      meetingHref,
      accessNote: o.access.note,
      settingsHref,
      unsubscribeHref: o.unsubscribeHref,
    });
  }
  return renderSummaryEmail({
    locale: o.locale,
    orgName: o.orgName,
    startedAt: o.meeting.started_at,
    meetingTitle: title,
    recipientName: o.recipient.person.name,
    missed: o.recipient.missed,
    content: summaryContent(o.items, {
      agendaRoles: o.meeting.agenda_roles,
      people: o.people,
      forPerson: o.recipient.person,
      today: o.today,
      requireFields: o.requireFields,
    }),
    buttonHref: o.access.href,
    accessNote: o.access.note,
    settingsHref,
    unsubscribeHref: o.unsubscribeHref,
  });
}

/** Where "Öppna protokollet" goes for this recipient, and the line under it. */
export function accessFor(
  r: Pick<Recipient, "userId">,
  m: { id: string; org_id: string; doc_id: string | null; started_by: string | null },
  shared: Set<string>,
  origin: string,
  starterName: string | null,
  locale: Locale = defaultLocale,
): { href: string; note: string | null } {
  const t = translator(locale);
  // No Google Doc (0074): the meeting's page in Simon Says is where the notes are, for everyone
  // (never a Docs link to nothing). Without an account the mail itself holds the decisions and tasks.
  if (!m.doc_id) {
    return { href: `${origin}/orgs/${m.org_id}/mote/${m.id}`, note: r.userId ? null : t("emails.summary.accessNoDoc") };
  }
  if (r.userId && (r.userId === m.started_by || shared.has(r.userId))) return { href: docUrl(m.doc_id), note: null };
  if (r.userId) {
    return {
      href: `${origin}/orgs/${m.org_id}#mote-${m.id}`,
      note: t("emails.summary.accessMember"),
    };
  }
  return {
    href: docUrl(m.doc_id),
    note: t("emails.summary.accessOther", { starter: starterName ?? t("emails.summary.starterFallback") }),
  };
}

/**
 * Handle one meeting's summary. Null when there is nothing to do (not done yet, its Doc is paused,
 * already handled, or another sender claimed it first).
 */
export async function sendMeetingSummaries(
  meetingId: string,
  deps: SummaryDeps,
  opts: { deadlineAt?: Date } = {},
): Promise<SummaryResult | null> {
  const db = supabaseAdmin();
  const m = must(
    "summary: meeting",
    await db
      .from("meetings")
      .select("id, org_id, status, is_test, doc_id, doc_paused_at, started_at, started_by, agenda_roles, agenda_labels, title, summary_state, private")
      .eq("id", meetingId)
      .maybeSingle(),
  ) as MeetingForSummary | null;
  if (!m || m.status !== "done" || m.doc_paused_at) return null;
  if (m.summary_state !== null && m.summary_state !== "sending") return null;
  // A Privat recording (0045): its own summary (one Claude call) to the recorder only.
  const space = must("summary: space", await db.from("orgs").select("*").eq("id", m.org_id).maybeSingle()) as { kind?: string } | null;
  if (space?.kind === "privat") return sendPrivatSummary(m.id, { mailer: deps.mailer, now: deps.now, summarize: deps.summarize }, opts);
  // The tree (Företag 0050, a förening with groups 0054): tasks for owners who can't see this
  // meeting wait for approval, never mailed.
  const isForetag = space?.kind === "foretag";
  const tree = hasTree(space);
  // A Privat möte narrows who sees it with the tree off too (0072): its tasks for others are held.
  if ((tree || m.private) && !m.is_test) await holdCrossingTasks(m.id);

  let state: SummaryState;
  let recipients: Recipient[] = [];
  let mode: SummaryMode = "missed";
  let orgName = "";
  let people: SummaryPerson[] = [];
  let items: SummaryItem[] = [];
  let unnamedVoices = 0;
  let requireFields = false;
  let unmatchedNames = 0;
  let rich: RichSummaryResult = { status: "none", reason: "scope" };
  if (m.is_test) {
    state = "test";
  } else {
    const org = must("summary: org", await db.from("orgs").select("*").eq("id", m.org_id).maybeSingle()) as {
      name: string;
      summary_mode: SummaryMode | null;
      require_task_fields?: boolean;
      kind?: string;
    } | null;
    if (!org) return null;
    orgName = org.name;
    requireFields = taskMode(org) === "require";
    mode = org.summary_mode ?? "missed";
    items = must(
      "summary: items",
      await db
        .from("note_items")
        .select("meeting_id, id, section, kind, text, owner, due, position, done, deleted_by_human, copy_of, anchor, owner_person_id, carried_from_meeting, carried_from_id, done_when, due_date, locked, owner_inferred")
        .eq("meeting_id", m.id),
    ) as SummaryItem[];
    if (mode === "off") state = "off";
    else if (!hasOwnNotes(items, m.agenda_roles)) state = "no_notes";
    else {
      const [peopleRows, speakers, members, calendarRow] = await Promise.all([
        db
          .from("people")
          .select("id, name, role, email, member_user_id, summary_selected, summary_removed_at")
          .eq("org_id", m.org_id),
        db.from("speaker_map").select("el_session_id, speaker_label, person_id, display_name, merged_into_label, needs_confirm, split").eq("meeting_id", m.id),
        orgMemberList(m.org_id),
        // 0046, read on its own: a database without the column only loses the calendar's help.
        db.from("meetings").select("calendar_event").eq("id", m.id).maybeSingle(),
      ]);
      const calendarEvent = calendarRow.error ? null : (calendarRow.data as { calendar_event?: unknown } | null)?.calendar_event;
      m.calendar_event = calendarEvent;
      const calendar = parseMeetingEvent(calendarEvent);
      people = must("summary: people", peopleRows) as SummaryPerson[];
      const attendance = presentPeople({
        people,
        speakers: must("summary: speakers", speakers) as SummarySpeaker[],
        attendeeNames: items.filter((r) => r.section === "attendees" && !r.deleted_by_human).map((r) => r.text),
        startedBy: m.started_by,
      });
      unnamedVoices = attendance.unnamedVoices;
      unmatchedNames = attendance.unmatchedNames;
      // The structured summary (0085), once, for every meeting with notes of its own (also when
      // nobody is mailed: the meeting page shows it). Before the invites are queued, so a run that
      // waits for it (another run's call is out, too little time) has changed nothing; the cron
      // comes back. Anything short of a stored summary: the notes-only e-mail.
      if (!m.private) {
        rich = await richSummary(
          { meeting: m, orgName, items, presentNames: people.filter((p) => attendance.present.has(p.id)).map((p) => p.name) },
          { now: deps.now, summarizeMeeting: deps.summarizeMeeting },
          () => (opts.deadlineAt ? opts.deadlineAt.getTime() - deps.now().getTime() : Infinity),
        ).catch((e: Error): RichSummaryResult => {
          console.error(`summary ${m.id}: ai: ${e.message}`.slice(0, 300));
          return { status: "none", reason: "error" };
        });
        if (rich.status === "wait") return null;
      }
      if (isForetag) {
        // The meeting's group + attendees, only accounts that can see it; neutral wording (no "missed").
        people = foretagSummaryPeople(people, await foretagScope(m.id, m.org_id));
        recipients = summaryRecipients({ mode: "all", people, members, attendance: { present: attendance.present, certain: false } });
      } else if (tree || m.private) {
        // A förening with groups (0054), or a Privat möte from before its groups were turned off:
        // its own mode, but only people whose account can see the meeting.
        people = viewerPeople(people, await viewerIds(m.id));
        recipients = summaryRecipients({ mode, people, members, attendance, expected: new Set(calendar?.expected ?? []) });
      } else {
        recipients = summaryRecipients({ mode, people, members, attendance, expected: new Set(calendar?.expected ?? []) });
      }
      // The growth loop (0067): attendees WITHOUT an account get the invite instead (queued here,
      // sent right after), so the summary list loses every invited address, on every run.
      if (!isForetag && !m.private) {
        await queueMeetingInvites({
          meeting: m,
          org: space as { kind?: string; groups_enabled?: boolean | null },
          mode,
          people: must("summary: people", peopleRows) as SummaryPerson[],
          speakers: must("summary: speakers", speakers) as SummarySpeaker[],
          expected: calendar?.expected ?? [],
          members,
        });
        const invited = await inviteAddresses(m.id);
        if (invited.size) {
          const removed = recipients.filter((r) => invited.has(r.email.trim().toLowerCase()));
          recipients = recipients.filter((r) => !invited.has(r.email.trim().toLowerCase()));
          // Remembered on the invite: should it not go out after all, the summary does (fallback.ts).
          for (const r of removed) {
            must(
              "summary: fallback mark",
              await db
                .from("meeting_invites")
                .update({ summary_fallback: true, summary_missed: r.missed })
                .eq("meeting_id", m.id)
                .eq("email", r.email.trim().toLowerCase())
                .eq("summary_fallback", false),
            );
          }
        }
      }
      state = recipients.length ? "sending" : mode === "missed" && !attendance.certain ? "uncertain" : "none";
    }
  }

  const richReady = rich.status === "ready" ? rich.summary : null;
  /** On the summary event when this run made the call (or the caps stopped it): its outcome. */
  const aiDetail = "ai" in rich && rich.ai ? { ai: rich.ai } : {};

  const stamp = { summary_at: deps.now().toISOString() };
  if (state !== "sending") {
    // Nothing to mail. A resumed run (`sending`) whose recipients are gone ends as sent.
    const final: SummaryState = m.summary_state === "sending" ? "sent" : state;
    const close = db.from("meetings").update({ summary_state: final, ...stamp }).eq("id", m.id).eq("status", "done");
    const closed = must(
      "summary: close",
      await (m.summary_state === null ? close.is("summary_state", null) : close.eq("summary_state", "sending")).select("id"),
    ) as unknown[];
    if (!closed.length) return null;
    await logEvent(m.id, "summary", { state: final, mode, recipients: 0, sent: 0, failed: 0, ...(unnamedVoices ? { unnamedVoices } : {}), ...(unmatchedNames ? { unmatchedNames } : {}), ...aiDetail });
    return { state: final, sent: 0, failed: 0 };
  }

  // `sending`: claimed by this run (fresh) or resumed (a run that stopped at its deadline or died).
  if (m.summary_state === null) {
    const claimed = must(
      "summary: claim",
      await db.from("meetings").update({ summary_state: "sending", ...stamp }).eq("id", m.id).eq("status", "done").is("summary_state", null).select("id"),
    ) as unknown[];
    if (!claimed.length) return null;
  }

  let sent = 0;
  let failed = 0;
  let optedOut = 0;
  let stopped = false;
  /** Recipients whose preference check could not be answered: retried by the next sweep. */
  let deferred = 0;
  const shared = new Set(
    (must("summary: shares", await db.from("meeting_doc_shares").select("user_id").eq("meeting_id", m.id)) as { user_id: string }[]).map(
      (s) => s.user_id,
    ),
  );
  const origin = appOrigin();
  const starterName = people.find((p) => m.started_by && p.member_user_id === m.started_by)?.name ?? null;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const timeLeft = () => (opts.deadlineAt ? opts.deadlineAt.getTime() - deps.now().getTime() : Infinity);
  let mailed = false;
  const accountLocales = await localesForUsers(recipients.flatMap((x) => (x.userId ? [x.userId] : [])), db);
  for (const r of recipients) {
    // Stop cleanly before the deadline; the cron resumes `sending` meetings.
    if (timeLeft() < SUMMARY_MIN_LEFT_MS) {
      stopped = true;
      break;
    }
    // The gate first: if it can't answer, nothing is claimed and the next sweep tries again.
    if ((await checkEmailGate({ userId: r.userId, email: r.email }, "meeting_summary", db)) === "unknown") {
      deferred++;
      continue;
    }
    // The ledger row next: a second sender (or a resumed run) never mails this person again.
    const ledger = must(
      "summary: ledger",
      await db
        .from("meeting_summary_sends")
        .upsert({ meeting_id: m.id, person_id: r.person.id }, { onConflict: "meeting_id,person_id", ignoreDuplicates: true })
        .select("person_id"),
    ) as unknown[];
    if (!ledger.length) continue;
    if (mailed) await sleep(SEND_GAP_MS);
    mailed = true;
    // In the recipient's language: their account's choice (read once for all), else the choice of
    // the account that signs in with their address (0043); Swedish when neither is known.
    const locale = r.userId ? (accountLocales.get(r.userId) ?? defaultLocale) : await localeForEmail(r.email, db);
    const access = accessFor(r, m, shared, origin, starterName, locale);
    const email = renderForRecipient({
      rich: richReady,
      canSeeTranscript: richReady ? await transcriptVisible(r.userId, m.id, db) : false,
      locale,
      orgName,
      meeting: m,
      recipient: r,
      people,
      items,
      access,
      origin,
      isAdmin: r.isAdmin,
      unsubscribeHref: emailPrefsUrl(r.email, "meeting_summary", origin),
      today: stockholmDay(deps.now()),
      requireFields,
    });
    // Through the e-mail gate (0039): an address or account that said no to meeting summaries
    // (Konto, /mejl, the one-click header) gets nothing; a check that can't be answered sends nothing.
    const result = await sendUserMail(
      deps.mailer,
      { userId: r.userId, email: r.email },
      "meeting_summary",
      { subject: email.subject, text: email.text, html: email.html, headers: listUnsubscribeHeaders(r.email, "meeting_summary", origin) },
      db,
    );
    const ok = result === "sent";
    if (ok) sent++;
    else if (result === "opted_out" || result === "invalid") optedOut++;
    else failed++;
    // Throws on a database error: the meeting stays `sending` and the next sweep resumes it.
    must("summary: record", await db.from("meeting_summary_sends").update({ sent: ok }).eq("meeting_id", m.id).eq("person_id", r.person.id));
  }
  const final: SummaryState = stopped || deferred ? "sending" : "sent";
  if (final === "sent") {
    must("summary: done", await db.from("meetings").update({ summary_state: "sent", ...stamp }).eq("id", m.id).eq("summary_state", "sending"));
  }
  await logEvent(m.id, "summary", {
    state: final,
    mode,
    recipients: recipients.length,
    sent,
    failed,
    ...(optedOut ? { optedOut } : {}),
    ...(deferred ? { deferred } : {}),
    ...aiDetail,
  });
  return { state: final, sent, failed };
}

/** Best effort: never throws (the meeting's end must not depend on e-mail). */
export async function trySendMeetingSummaries(
  meetingId: string,
  deps: SummaryDeps,
  opts: { deadlineAt?: Date } = {},
): Promise<SummaryResult | null> {
  let result: SummaryResult | null = null;
  try {
    result = await sendMeetingSummaries(meetingId, deps, opts);
  } catch (e) {
    console.error(`summary ${meetingId}: ${(e as Error).message}`.slice(0, 300));
  }
  // The invites it queued (0067), best effort.
  await trySendMeetingInvites(meetingId, deps);
  return result;
}

/**
 * The cron's step: done meetings that ended within SUMMARY_SWEEP_WINDOW_MS, whose summary is not
 * handled yet and whose Doc is not paused. `left()` false stops starting new ones.
 */
export async function sendPendingSummaries(
  deps: SummaryDeps,
  opts: { orgId?: string; left?: () => boolean; deadlineAt?: Date } = {},
): Promise<number> {
  const since = new Date(deps.now().getTime() - SUMMARY_SWEEP_WINDOW_MS).toISOString();
  let query = supabaseAdmin()
    .from("meetings")
    .select("id")
    .eq("status", "done")
    .or("summary_state.is.null,summary_state.eq.sending")
    .is("doc_paused_at", null)
    .gte("ended_at", since)
    .order("ended_at")
    .limit(50);
  if (opts.orgId) query = query.eq("org_id", opts.orgId);
  const rows = must("summary: pending", await query) as { id: string }[];
  let handled = await closeStaleSending(deps, opts.orgId, since);
  for (const r of rows) {
    if (opts.left && !opts.left()) break;
    if (await trySendMeetingSummaries(r.id, deps, { deadlineAt: opts.deadlineAt })) handled++;
  }
  // The growth loop (0067): queued invites a run missed, the one reminder, retention.
  if (!opts.left || opts.left()) await sendPendingInvites(deps, { orgId: opts.orgId, left: opts.left });
  return handled;
}

/**
 * `sending` meetings that ended before the sweep window: give up on them (state `partial`) so they
 * don't stay unfinished forever; the event counts who got it and who didn't.
 */
async function closeStaleSending(deps: SummaryDeps, orgId: string | undefined, since: string): Promise<number> {
  const db = supabaseAdmin();
  let query = db.from("meetings").select("id").eq("summary_state", "sending").lt("ended_at", since).limit(50);
  if (orgId) query = query.eq("org_id", orgId);
  const stale = must("summary: stale", await query) as { id: string }[];
  let closed = 0;
  for (const { id } of stale) {
    const done = must(
      "summary: partial",
      await db.from("meetings").update({ summary_state: "partial", summary_at: deps.now().toISOString() }).eq("id", id).eq("summary_state", "sending").select("id"),
    ) as unknown[];
    if (!done.length) continue;
    const ledger = must("summary: partial ledger", await db.from("meeting_summary_sends").select("sent").eq("meeting_id", id)) as { sent: boolean | null }[];
    await logEvent(id, "summary", {
      state: "partial",
      sent: ledger.filter((l) => l.sent === true).length,
      failed: ledger.filter((l) => l.sent !== true).length,
    });
    console.warn(`summary ${id}: gave up after ${SUMMARY_SWEEP_WINDOW_MS / 3600_000} h (partial)`);
    closed++;
  }
  return closed;
}
