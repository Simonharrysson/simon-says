import type { ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CountUp } from "@/components/motion/CountUp";
import { Enter } from "@/components/motion/Enter";
import { AppLink } from "@/components/ui/AppLink";
import { Badge } from "@/components/ui/badge";
import { ButtonLink } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { IconArrowRight, IconCheck, IconClock, IconExternal, IconMic, IconPlay } from "@/components/ui/icons";
import { Skeleton } from "@/components/ui/skeleton";
import { ConnectCalendarButton } from "@/components/calendar/CalendarConnect";
import type { FormAction } from "@/components/ui/ConfirmAction";
import { formatDuration } from "@/lib/format";
import { stockholmDay } from "@/lib/home/tasks";
import { intlTag, type Locale } from "@/lib/i18n/config";
import type { HeroDay, HeroState } from "@/lib/meetings/next-meeting";
import type { SummaryStatus } from "@/lib/meetings/recap";
import { cn } from "@/lib/utils";
import { RefreshWhile } from "./RefreshWhile";
import { PAGE_HEIGHT } from "./doc-page";
import { StartDisclosure } from "./StartDisclosure";
import { StartPreview, type PreviewTemplate } from "./StartPreview";
import { plannedStart, previewDocument, STANDARD_KEY, startOffer, templateParam, type StartTemplate } from "@/lib/meetings/start-preview";
import { summaryWordsOf, templateSummaries } from "@/lib/templates/naming";

/** "ons 2 dec" (+ " 12.00"); English "Wed 2 Dec" (+ " 12:00"). */
export function nextMeetingWhen(date: string, time: string | null, locale: Locale = "sv"): string {
  const d = new Intl.DateTimeFormat(intlTag(locale), { weekday: "short", day: "numeric", month: "short", timeZone: "Europe/Stockholm" })
    .format(new Date(`${date}T12:00:00Z`))
    .replace(/\./g, "")
    .replace(/,/g, "");
  return `${d}${time ? ` ${locale === "en" ? time.slice(0, 5) : time.slice(0, 5).replace(":", ".")}` : ""}`;
}

/** "18.02" / "18:02", Stockholm time. */
function clock(iso: string, locale: Locale): string {
  const s = new Intl.DateTimeFormat(intlTag(locale), { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Stockholm" }).format(new Date(iso));
  return locale === "en" ? s : s.replace(":", ".");
}

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const dayKey = (day: HeroDay | null) => (!day ? "other" : day.type === "weekday" ? WEEKDAYS[day.weekday] : day.type === "date" ? "other" : day.type);

/** An upcoming event of the förening's calendar (todo #14), as the card shows it. */
export interface CalendarEventLink {
  id: string;
  title: string;
  /** Swedish local `YYYY-MM-DD` and `HH:MM`. */
  date: string;
  time: string;
  /** From 30 minutes before its start until its end: "Starta" is offered. */
  now: boolean;
  /** Invited people of the förening (matched, not declined), by name. */
  expected?: string[];
}

/** The card's calendar part: absent when the förening has no calendar. */
export type StartCalendar =
  | { state: "ok"; events: CalendarEventLink[] }
  | { state: "disconnected"; connect: FormAction }
  | { state: "unavailable" };

/** The meeting the card is about (live, ending, just ended), from the page's own lists. */
export interface HeroMeetingInfo {
  id: string;
  title: string | null;
  startedAt: string;
  endedAt: string | null;
  /** How long it lasted (lib/meetings/duration.ts: never shorter than its transcript). */
  durationSeconds?: number | null;
  decisions: number;
  tasks: number;
}

/** The calendar's part. Absent: no calendar. */
export type HeroCalendar = StartCalendar;

export interface NextMeetingHeroProps {
  orgId: string;
  state: HeroState;
  meeting?: HeroMeetingInfo | null;
  /** Just ended: what happened to the summary e-mail. */
  summary?: SummaryStatus | null;
  /** Live: may this viewer continue it on this device (signed in, the live page exists). */
  continueHref?: string | null;
  /** Live: where the notes are written (the Doc link, or "ask for access"). */
  liveDoc?: ReactNode;
  /** Live: "Avsluta mötet" (admins and its starter) beside Fortsätt; the cards below never repeat the meeting. */
  endAction?: ReactNode;
  calendar?: HeroCalendar;
  /** The calendar's next events after the card's own (at most 3): "Senare i kalendern" with Förbered / Starta. */
  later?: CalendarEventLink[];
  /**
   * The calendar is still being read and may change which meeting is next: the card holds its
   * place with neutral placeholders instead of words that would swap when it answers.
   */
  pending?: boolean;
  /** The quiet "Mer" menu (service admins: Testmöte). */
  more?: ReactNode;
  /** A Företag: "Starta möte" goes straight to the start screen (no Förbered there). */
  foretag?: boolean;
  /** The förening's documents live in Simon Says (every org since PR D): the Företag card says so. */
  docless?: boolean;
  /**
   * The templates a new Doc can be made from (Standard first, lib/meetings/start-preview.ts), and
   * the one preselected. Absent: the card offers the plain buttons (no page preview).
   */
  templates?: StartTemplate[];
  initialTemplate?: string;
  /** Admins: Inställningar → Mallar, a quiet "Ladda upp mall" beside the picker's page (0093). */
  templatesHref?: string;
  /** Swedish local today (`YYYY-MM-DD`): the day a meeting started now is on. */
  today?: string;
}

/**
 * The Möten tab's "Nästa möte" card: the weekly loop in one place, its state from
 * `nextMeetingState` (lib/meetings/next-meeting.ts). Not prepared (the page "Starta mötet" will
 * create, its template picker, and a quiet "Förbered tisdagens möte") → prepared (the agenda's
 * page, "Starta mötet") → live ("Fortsätt mötet") →
 * notes being finished → just ended (recap, the summary e-mail, "Se beslut och uppgifter"). Each
 * state rises in when it replaces another (a client render), never on a page load.
 */
export function NextMeetingHero(props: NextMeetingHeroProps) {
  const { orgId, state, more } = props;
  const t = useTranslations("start.hero");
  const tForetag = useTranslations("foretag");
  const tCal = useTranslations("calendar");
  const tTypes = useTranslations("formats.meetingTypes");
  const tTemplates = useTranslations("formats.templates");
  const tOrg = useTranslations("org");
  const locale = useLocale() as Locale;
  const m = props.meeting;

  let label: ReactNode = t("label");
  let title: ReactNode;
  let text: ReactNode = null;
  let extra: ReactNode = null;
  let actions: ReactNode = null;
  let preview: ReactNode = null;
  const today = props.today ?? stockholmDay(new Date());
  // The templates as the card shows them, every one dated like the meeting the card is about:
  // the planned day (and time), one source for all (`plannedStart`).
  const planned = plannedStart(state, today);
  // Each with what tells it apart ("Agenda: … · numrerad"): two templates never look alike.
  // Standard is topic-led (its own line), so it never sets the others apart.
  const formats = (props.templates ?? []).filter((tpl) => tpl.key !== STANDARD_KEY);
  const summaries = templateSummaries(
    formats.map((tpl) => tpl.profile),
    summaryWordsOf((k) => tTemplates(`summary.${k}`)),
  );
  const templates: PreviewTemplate[] = (props.templates ?? []).map((tpl) => ({
    key: tpl.key,
    name: tpl.name,
    param: templateParam(tpl),
    doc: previewDocument({ profile: tpl.profile, date: planned.date, time: planned.time }),
    description: tpl.key === STANDARD_KEY ? t("standardSummary") : summaries[formats.indexOf(tpl)],
  }));
  const offer = startOffer(state.kind, templates.length > 0);
  const initialKey = props.initialTemplate ?? templates[0]?.key ?? "";
  /** "Väntas: Anna, Erik" from the calendar invite, when known; else nothing. */
  const expectedLine = (names: string[] | undefined): ReactNode => (names?.length ? t("expected", { names: names.join(", ") }) : null);

  const calendarLine = (): ReactNode => {
    const cal = props.calendar;
    if (!cal || (state.kind !== "prepared" && state.kind !== "unprepared")) return null;
    let line: ReactNode = null;
    if (cal.state === "unavailable") line = <span className="min-w-0 wrap-anywhere">{tCal("unavailable")}</span>;
    else if (cal.state === "disconnected")
      line = (
        <>
          <span className="min-w-0">{tCal("connectHint")}</span>
          <ConnectCalendarButton action={cal.connect} back={`/orgs/${orgId}`} variant="ghost" />
        </>
      );
    else if (state.kind === "prepared")
      line = state.event ? (
        <span className="min-w-0 wrap-anywhere">{t("calendarSame", { title: state.event.title || tCal("untitled") })}</span>
      ) : cal.events.length ? null : (
        <span className="min-w-0 wrap-anywhere">{tCal("nothingUpcoming")}</span>
      );
    else if (!state.event) line = <span className="min-w-0 wrap-anywhere">{tCal("nothingUpcoming")}</span>;
    // The card's own event: its day and time are already under the title.
    else line = null;
    if (!line) return null;
    return <div className="flex min-h-8 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-3">{line}</div>;
  };

  switch (state.kind) {
    case "live": {
      label = (
        <>
          <Badge tone="live">{t("liveBadge")}</Badge>
          {m && <span>{t("liveSince", { time: clock(m.startedAt, locale) })}</span>}
        </>
      );
      title = t("liveTitle");
      text = props.liveDoc;
      actions =
        props.continueHref || props.endAction ? (
          <>
            {props.continueHref && (
              <ButtonLink href={props.continueHref} variant="primary" size="lg" icon={<IconPlay size={18} />} className="max-sm:w-full">
                {t("continue")}
              </ButtonLink>
            )}
            {props.endAction}
          </>
        ) : null;
      break;
    }
    case "ending": {
      label = <Badge tone="neutral">{t("endingBadge")}</Badge>;
      title = t("endingTitle");
      text = t("endingText");
      extra = <RefreshWhile meetingId={state.meetingId} status="ending" ms={5000} />;
      break;
    }
    case "ended": {
      label = (
        <>
          <span>{t("endedLabel")}</span>
          <Badge tone="success">{t("endedBadge")}</Badge>
        </>
      );
      title = m?.title ?? (m ? nextMeetingWhen(stockholmDay(m.startedAt), null, locale) : t("endedLabel"));
      const seconds = m?.durationSeconds ?? (m?.endedAt ? (Date.parse(m.endedAt) - Date.parse(m.startedAt)) / 1000 : null);
      text = m ? (
        <>
          <CountUp text={tOrg("itemCounts", { decisions: m.decisions, tasks: m.tasks })} />
          {seconds !== null && seconds >= 0 && ` · ${formatDuration(seconds, locale)}`}
        </>
      ) : null;
      const s = props.summary;
      extra =
        s && s.state !== "none" ? (
          <p className="flex items-center gap-2 text-sm text-ink-2">
            {s.state === "pending" ? <IconClock size={16} className="flex-none text-ink-3" /> : <IconCheck size={16} className={cn("flex-none", s.state === "sent" ? "text-green" : "text-ink-3")} />}
            {s.state === "sent" ? t("summarySent", { count: s.sent }) : s.state === "pending" ? t("summaryPending") : t("summaryOff")}
          </p>
        ) : null;
      const recent = (
        <>
          {m && (
            <ButtonLink href={`/orgs/${orgId}/mote/${m.id}`} variant="primary" size="lg" icon={<IconArrowRight size={18} />} className="max-sm:w-full">
              {t("toMeeting")}
            </ButtonLink>
          )}
          <ButtonLink href={`/orgs/${orgId}/forbered`} variant="secondary" size="lg" className="max-sm:w-full">
            {t("prepareNext")}
          </ButtonLink>
        </>
      );
      // Another meeting can always start (a Företag runs several a day). With templates, through
      // the same page and picker as the next meeting's card, opened under the recent meeting.
      if (offer === "expand") {
        preview = (
          <StartDisclosure actions={recent} templates={templates} initialKey={initialKey} startHref={`/meetings/ny/${orgId}`} variant={props.foretag ? "secondary" : "ghost"} />
        );
        break;
      }
      actions = (
        <>
          {recent}
          <ButtonLink href={`/meetings/ny/${orgId}`} variant={props.foretag ? "secondary" : "ghost"} size="lg" icon={<IconMic />} className="max-sm:w-full">
            {t("start")}
          </ButtonLink>
        </>
      );
      break;
    }
    case "prepared": {
      const p = state.prepared;
      // 0096: the calendar event's title (or "Förberett möte"); an older agenda Doc: its meeting type.
      const name = p.kind && p.docUrl ? tTypes(`${p.kind}.name`) : p.title || state.event?.title || t("preparedTitle");
      title = `${name} · ${nextMeetingWhen(p.date, p.time, locale)}`;
      text = (
        <>
          {t("preparedText")}
          {state.event?.expected?.length ? <span className="block">{expectedLine(state.event.expected)}</span> : null}
        </>
      );
      extra = calendarLine();
      // 0096: the start uses this very agenda (re-read as the starter) on its own day; on another
      // day "Starta mötet" starts that day's meeting (the start refuses another meeting's agenda).
      // A calendar event's agenda starts as that event (its only meeting); a day's agenda starts
      // without one (an event would make it another meeting's).
      const startEvent = p.eventId ? (p.date === today ? p.eventId : null) : p.id ? null : state.event?.now ? state.event.id : null;
      const startParams = [...(startEvent ? [`event=${encodeURIComponent(startEvent)}`] : []), ...(p.id && p.date === today ? [`forberedd=${p.id}`] : [])];
      const startHref = `/meetings/ny/${orgId}${startParams.length ? `?${startParams.join("&")}` : ""}`;
      const changeHref = `/orgs/${orgId}/forbered?datum=${p.date}${p.eventId ? `&event=${encodeURIComponent(p.eventId)}` : ""}`;
      const agendaLinks = (
        <>
          {p.docUrl && (
            <a href={p.docUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-ink-2">
              {t("agenda")}
              <IconExternal size={14} />
            </a>
          )}
          <AppLink href={changeHref} className="text-ink-3">
            {t("change")}
          </AppLink>
        </>
      );
      // The agenda Doc exists: the page shows what was written into it (its format and items).
      preview = p.profile ? (
        <StartPreview
          fixed
          templates={[{ key: "prepared", name: t("agenda"), param: "", doc: previewDocument({ profile: p.profile, items: p.items?.map((label) => ({ label })), date: planned.date, time: planned.time }) }]}
          initialKey="prepared"
          startHref={startHref}
          links={agendaLinks}
        />
      ) : null;
      actions = preview ? null : (
        <>
          <ButtonLink href={startHref} variant="primary" size="lg" icon={<IconMic />} className="max-sm:w-full">
            {t("startPrepared")}
          </ButtonLink>
          <span className="flex items-center gap-4 text-sm">{agendaLinks}</span>
        </>
      );
      break;
    }
    case "unprepared": {
      const ev = state.event;
      // No agenda is a normal state: the card says what the meeting is and shows its page.
      title = ev ? ev.title || tCal("untitled") : t("meetingOn", { when: nextMeetingWhen(today, null, locale) });
      text = ev ? (
        <>
          {t("calendarWhen", { when: nextMeetingWhen(ev.date, ev.time, locale) })}
          {ev.now && ` · ${t("nowShort")}`}
          {ev.expected?.length ? <span className="block">{t("expected", { names: ev.expected.join(", ") })}</span> : null}
        </>
      ) : props.calendar && props.calendar.state !== "disconnected" ? (
        // Nothing in the calendar (or it didn't answer): said in the line under the title, the
        // same place an event's day and time take, so the card keeps its height when it answers.
        <span className="block text-sm leading-6 text-ink-3">{props.calendar.state === "unavailable" ? tCal("unavailable") : tCal("nothingUpcoming")}</span>
      ) : null;
      extra = ev || props.calendar?.state !== "disconnected" ? null : calendarLine();
      const prepareHref = ev ? `/orgs/${orgId}/forbered?datum=${ev.date}&event=${encodeURIComponent(ev.id)}` : `/orgs/${orgId}/forbered`;
      const startHref = `/meetings/ny/${orgId}${ev?.now ? `?event=${encodeURIComponent(ev.id)}` : ""}`;
      const prepareLabel = state.day?.type === "date" ? t("prepareDate", { date: nextMeetingWhen(state.day.date, null, locale) }) : t(`prepare.${dayKey(state.day)}`);
      preview =
        offer === "page" ? (
          <StartPreview
            templates={templates}
            initialKey={initialKey}
            startHref={startHref}
            // Förbered möte, in the app (0096): every org kind.
            prepare={{ href: prepareHref, label: prepareLabel }}
            links={
              props.templatesHref ? (
                <AppLink href={props.templatesHref} className="text-ink-3">
                  {tTemplates("upload")}
                </AppLink>
              ) : undefined
            }
          />
        ) : null;
      actions = preview ? null : (
        <>
          <ButtonLink href={startHref} variant="primary" size="lg" icon={<IconMic />} className="max-sm:w-full">
            {t("startPrepared")}
          </ButtonLink>
          <AppLink href={prepareHref} className="text-sm text-ink-2">
            {prepareLabel}
          </AppLink>
        </>
      );
      break;
    }
    case "start": {
      // A Företag: who the meeting is for is chosen on the start screen.
      title = tForetag("start.title");
      text = props.docless ? t("doclessText") : tForetag("start.text");
      actions = (
        <ButtonLink href={`/meetings/ny/${orgId}`} variant="primary" size="lg" icon={<IconMic />} className="max-sm:w-full">
          {t("start")}
        </ButtonLink>
      );
      break;
    }
  }

  // Read out when the card changes state in place (live → ending → ended), never on a page load.
  const announce = state.kind === "live" ? t("liveTitle") : state.kind === "ending" ? t("endingTitle") : state.kind === "ended" ? t("announceEnded") : "";
  const later = props.later ?? [];

  // The loading card reserves exactly what the answered one renders: a prepared agenda shows its
  // page (no picker) only when its format is known; an unprepared one shows the picker and page.
  const pendingPage = state.kind === "prepared" ? !!state.prepared.profile : state.kind === "unprepared" && !!props.templates?.length;
  const pendingPicker = state.kind === "unprepared" && (props.templates?.length ?? 0) > 1;
  if (props.pending)
    return (
      <section data-slot="card" data-hero="pending" className={cn(cardClass, "p-6")} aria-labelledby="next-meeting-title" aria-busy="true">
        <div className="flex flex-col gap-4">
          <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <p className="text-sm font-medium text-ink-3">{t("label")}</p>
            {more}
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <h2 id="next-meeting-title" className="text-xl tracking-[-0.02em]">
              <span className="sr-only">{t("calendarLoading")}</span>
              <Skeleton className="my-1 h-5 w-52 max-w-full" aria-hidden="true" />
            </h2>
            <Skeleton className="my-1 h-4 w-72 max-w-full" aria-hidden="true" />
          </div>
          {/* The page and its picker keep their place while the calendar answers (no layout shift). */}
          {pendingPage ? (
            <>
              {pendingPicker && (
                // The picker and its one description line (StartPreview), the same height.
                <div className="flex flex-col gap-1.5" aria-hidden="true">
                  <Skeleton className="h-10 w-56 max-w-full" />
                  <Skeleton className="my-0.5 h-3 w-64 max-w-full" />
                </div>
              )}
              <div aria-hidden="true" className={cn("w-full max-w-xl rounded-md bg-sunk px-5 pt-4 sm:px-7 sm:pt-5", PAGE_HEIGHT)}>
                <div className="flex flex-col gap-3">
                  <Skeleton className="h-3 w-24" />
                  <Skeleton className="h-2 w-3/5" />
                  <Skeleton className="h-2 w-2/5" />
                  <Skeleton className="mt-2 h-3 w-20" />
                  <Skeleton className="h-2 w-1/2" />
                </div>
              </div>
            </>
          ) : null}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center" aria-hidden="true">
            <Skeleton className="h-12 w-full sm:w-44" />
            <Skeleton className="h-4 w-40 self-center" />
          </div>
        </div>
      </section>
    );

  return (
    <section data-slot="card" data-hero={state.kind} className={cn(cardClass, "p-6")} aria-labelledby="next-meeting-title">
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {announce}
      </p>
      <Enter key={state.kind}>
        <div data-enter-item className="flex flex-col gap-4">
          <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <p className="flex items-center gap-2 text-sm font-medium text-ink-3">{label}</p>
            {more}
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <h2 id="next-meeting-title" className="text-xl tracking-[-0.02em] wrap-anywhere">
              {title}
            </h2>
            {text && <div className="text-ink-2">{text}</div>}
          </div>
          {extra}
          {preview}
          {actions && <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">{actions}</div>}
          {later.length > 0 && (state.kind === "prepared" || state.kind === "unprepared") && (
            <div className="flex flex-col gap-1 border-t border-line pt-3">
              <p className="text-sm text-ink-3" id="calendar-later">
                {tCal("laterLabel")}
              </p>
              <ul aria-labelledby="calendar-later" className="divide-y divide-line">
                {later.map((e) => {
                  const name = e.title || tCal("untitled");
                  return (
                    <li key={e.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-sm">
                      <span className="min-w-0 wrap-anywhere">
                        <span className="text-ink-2">{nextMeetingWhen(e.date, e.time, locale)}</span> · <span className="font-medium">{name}</span>
                      </span>
                      <span className="flex items-center gap-1">
                        {e.now && (
                          <ButtonLink href={`/meetings/ny/${orgId}?event=${encodeURIComponent(e.id)}`} variant="ghost" size="sm" aria-label={tCal("startLabel", { title: name })}>
                            {tCal("start")}
                          </ButtonLink>
                        )}
                        <ButtonLink href={`/orgs/${orgId}/forbered?datum=${e.date}&event=${encodeURIComponent(e.id)}`} variant="ghost" size="sm" aria-label={tCal("prepareLabel", { title: name })}>
                          {tCal("prepare")}
                        </ButtonLink>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      </Enter>
    </section>
  );
}
