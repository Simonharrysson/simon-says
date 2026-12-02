import { Fragment, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Presence, PresenceLi } from "@/components/motion/Presence";
import { AppLink } from "@/components/ui/AppLink";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { ButtonLink, buttonVariants } from "@/components/ui/button";
import { ConfirmAction, type FormAction } from "@/components/ui/ConfirmAction";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconAlert, IconArrowRight, IconCheck, IconChevronDown, IconExternal, IconPlay, IconStop, IconTrash, IconUsers } from "@/components/ui/icons";
import type { DocAccess } from "@/lib/docs/access-state";
import type { MeetingStatus } from "@/lib/db/types";
import { formatDateTime, formatDay, formatDuration, formatMeetingDate, formatMonth, monthKey } from "@/lib/format";
import type { Locale } from "@/lib/i18n/config";
import { canEndFromOrgPage } from "@/lib/meetings/access";
import type { MeetingListInfo } from "@/lib/meetings/list";
import { meetingSeconds } from "@/lib/meetings/seconds";
import { ATTENDEES_SHOWN, type ImportedCard, type MeetingCardContent, type MeetingCards, type Takeaway } from "@/lib/meetings/takeaways";
import { canResume, docUrl, meetingDeleteState } from "@/lib/ui/meetings";
import { cn } from "@/lib/utils";
import { DocAccessButton } from "./DocAccessButton";
import type { OrgDetailMeeting } from "./OrgDetailView";

// The Möten tab's meetings as cards (lib/meetings/takeaways.ts): the title is the hero, then the
// day and who was there, then at most three quiet takeaways. Grouped by month (Stockholm time).
//
// Layout: one column on a phone; two from a 48rem-wide list (a container query, so the member
// view's narrower column beside its sidebar gets the right count too). Two columns keep a takeaway
// line at a readable length (about 60–70 characters) and show a month of weekly meetings at a
// glance; one wide column would stretch each line across the page.
//
// No box in a box: each card is a surface on the board (its hairline is the only frame); inside
// it, only text, a tint and borderless controls. The whole card opens the meeting page: the title
// link stretches over it (::after), and the card's own controls sit above that layer. Lift and
// press only on a card that opens something (an imported protocol has no page). The cards rise in
// with the tab's stagger (components/motion/Enter.tsx: `data-slot="card"`), never on a page load.

/** The list shows this many, newest first; the rest open under "Visa fler". */
export const MEETINGS_SHOWN = 5;

/**
 * Split for the list: running and resumable meetings always show (a Testmöte too: it has
 * controls); other Testmöten fold away under "Visa testmöten"; the rest newest first, 5 shown.
 */
export function splitMeetings<M extends OrgDetailMeeting>(meetings: M[], info: Record<string, MeetingListInfo> | undefined): { shown: M[]; more: M[]; tests: M[] } {
  const pinned = (m: M) => m.status === "live" || m.status === "ending" || (m.status === "abandoned" && canResume(m));
  const sorted = [...meetings].sort((a, b) => b.started_at.localeCompare(a.started_at));
  const tests = sorted.filter((m) => info?.[m.id]?.isTest && !pinned(m));
  const main = sorted.filter((m) => !tests.includes(m));
  return { shown: main.slice(0, MEETINGS_SHOWN), more: main.slice(MEETINGS_SHOWN), tests };
}

/** One card in the list: a meeting of the org, or an imported protocol (0032). */
export type MeetingEntry = { kind: "meeting"; at: string; meeting: OrgDetailMeeting } | { kind: "import"; at: string; card: ImportedCard };

/** The list's entries: the meetings as splitMeetings orders them, imported protocols merged in by date. */
export function splitEntries(
  meetings: OrgDetailMeeting[],
  imported: ImportedCard[],
  info: Record<string, MeetingListInfo> | undefined,
): { shown: MeetingEntry[]; more: MeetingEntry[]; tests: MeetingEntry[] } {
  const { shown, more, tests } = splitMeetings(meetings, info);
  const asEntry = (m: OrgDetailMeeting): MeetingEntry => ({ kind: "meeting", at: m.started_at, meeting: m });
  // Pinned meetings (running, resumable) stay on top; the rest is one timeline, newest first.
  const pinned = shown.filter((m) => m.status !== "done" && m.status !== "abandoned").map(asEntry);
  const rest = [...shown.filter((m) => !pinned.some((p) => p.kind === "meeting" && p.meeting.id === m.id)), ...more].map(asEntry);
  const imports: MeetingEntry[] = imported.map((card) => ({ kind: "import", at: `${card.date}T12:00:00.000Z`, card }));
  const main = [...pinned, ...[...rest, ...imports].sort((a, b) => b.at.localeCompare(a.at))];
  return { shown: main.slice(0, MEETINGS_SHOWN), more: main.slice(MEETINGS_SHOWN), tests: tests.map(asEntry) };
}

const statusTone: Record<MeetingStatus, BadgeTone> = {
  live: "live",
  ending: "neutral",
  done: "success",
  abandoned: "neutral",
};

export type MeetingsPanelProps = {
  viewerEmail?: string | null;
  access: (m: OrgDetailMeeting) => DocAccess;
  starter: (m: OrgDetailMeeting) => string;
  meetings: OrgDetailMeeting[];
  info?: Record<string, MeetingListInfo>;
  /** Each meeting's card content and the imports (lib/meetings/cards.ts); absent: titles and dates only. */
  cards?: MeetingCards;
  orgId: string;
  isAdmin: boolean;
  userId: string | null;
  deleteMeeting: FormAction;
  endMeeting?: FormAction;
  liveMeetingHref?: (meetingId: string) => string;
  /** "Ladda upp" (0074): meetings get no Google Doc, so the empty state never promises one. */
  docless?: boolean;
};

export function MeetingsPanel(props: MeetingsPanelProps) {
  const { meetings, info, viewerEmail, cards } = props;
  const t = useTranslations("org");
  const imported = cards?.ok ? cards.imported : [];
  const { shown, more, tests } = splitEntries(meetings, imported, info);
  const fold = "group/fold [&[open]>summary_svg]:rotate-180";
  const summary =
    "press inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md px-2 text-sm font-medium text-ink-2 hover:bg-sunk hover:text-ink [&::-webkit-details-marker]:hidden";
  const empty = meetings.length === 0 && imported.length === 0;
  return (
    <section aria-labelledby="meetings-title" className="@container flex flex-col gap-4" data-meetings>
      <div className="flex min-h-8 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="meetings-title" className="text-lg font-semibold tracking-[-0.02em]">
          {t("meetingsTitle")}
        </h2>
      </div>
      {cards && !cards.ok && (
        // Labelled error: the notes could not be read; titles and dates still show.
        <p role="status" className="-mt-2 flex items-start gap-2 text-sm text-ink-2" data-cards-error>
          <IconAlert size={16} className="mt-[0.15rem] flex-none text-ink-3" />
          <span>{t("cardsError")}</span>
        </p>
      )}
      {empty ? (
        <EmptyState title={t("noMeetingsTitle")}>
          <p>{t(props.docless ? "noMeetingsTextUpload" : "noMeetingsText")}</p>
        </EmptyState>
      ) : (
        <>
          {shown.length > 0 && <CardList entries={shown} labelledBy="meetings-title" {...props} />}
          {more.length > 0 && (
            <details className={fold}>
              <summary className={summary}>
                <IconChevronDown size={16} className="transition-transform duration-120" />
                {t("showMore", { count: more.length })}
              </summary>
              <div className="mt-3">
                <CardList entries={more} label={t("olderMeetings")} {...props} />
              </div>
            </details>
          )}
          {tests.length > 0 && (
            <details className={fold}>
              <summary className={summary}>
                <IconChevronDown size={16} className="transition-transform duration-120" />
                {t("showTests", { count: tests.length })}
              </summary>
              <div className="mt-3">
                <CardList entries={tests} label={t("testMeetings")} {...props} />
              </div>
            </details>
          )}
          {viewerEmail && meetings.some((m) => m.doc_id) && <p className="px-1 text-sm text-ink-3">{t("meetingsFootEmail", { email: viewerEmail })}</p>}
        </>
      )}
    </section>
  );
}

/**
 * A grid of cards with a quiet month header wherever the month changes. The headers are visual
 * (each card says its own day), so the list's items are the cards alone.
 */
function CardList({ entries, labelledBy, label, ...props }: MeetingsPanelProps & { entries: MeetingEntry[]; labelledBy?: string; label?: string }) {
  const locale = useLocale() as Locale;
  let month: string | null = null;
  const items: ReactNode[] = [];
  for (const e of entries) {
    const key = monthKey(e.at);
    if (key !== month) {
      month = key;
      items.push(
        <li key={`month-${key}`} aria-hidden="true" className="col-span-full px-1 pt-3 text-xs font-medium tracking-[0.02em] text-ink-3 first:pt-0" data-month={key}>
          {formatMonth(e.at, locale)}
        </li>,
      );
    }
    items.push(
      e.kind === "meeting" ? (
        <PresenceLi key={e.meeting.id} id={`mote-${e.meeting.id}`} className="min-w-0 scroll-mt-6">
          <MeetingCard meeting={e.meeting} content={props.cards?.ok ? props.cards.cards[e.meeting.id] : undefined} {...props} />
        </PresenceLi>
      ) : (
        <li key={`import-${e.card.id}`} className="min-w-0">
          <ImportCard card={e.card} />
        </li>
      ),
    );
  }
  return (
    <ul aria-labelledby={labelledBy} aria-label={labelledBy ? undefined : label} className="grid grid-cols-1 gap-3 @3xl:grid-cols-2">
      <Presence>{items}</Presence>
    </ul>
  );
}

const cardBase = "group/card relative flex h-full flex-col rounded-lg bg-surface p-5 text-ink shadow-panel max-[30rem]:p-4";
// Opens a page: lift under a mouse, a press when the card's link is pressed (not its buttons).
const cardOpens = "lift transition-[translate,box-shadow,scale] duration-200 ease-out has-[[data-card-link]:active]:scale-[0.99] motion-reduce:transition-none";

/** A meeting's card: its controls (Dokument, Fortsätt, Avsluta, Radera) sit above the card's link. */
function MeetingCard({
  meeting,
  content,
  info,
  orgId,
  isAdmin,
  userId,
  deleteMeeting,
  endMeeting,
  liveMeetingHref,
  access,
  starter,
  viewerEmail,
}: MeetingsPanelProps & { meeting: OrgDetailMeeting; content?: MeetingCardContent }) {
  const t = useTranslations("org");
  const tg = useTranslations("foretag.picker");
  const common = useTranslations("common");
  const locale = useLocale() as Locale;
  const state = meetingDeleteState(meeting, { isAdmin, userId });
  const mine = userId !== null && meeting.started_by === userId;
  const about = info?.[meeting.id];
  const date = formatMeetingDate(meeting.started_at, undefined, locale);
  const duration = meeting.ended_at && formatDuration(meetingSeconds(meeting.started_at, meeting.ended_at, about?.transcriptEndMs) ?? 0, locale);
  const title = content?.title ?? about?.title ?? null;
  const opens = meeting.status === "done";
  const titleId = `mote-${meeting.id}-titel`;
  const finished = meeting.status === "done" || meeting.status === "abandoned";
  return (
    <article aria-labelledby={titleId} data-slot="card" data-meeting-card className={cn(cardBase, opens && cardOpens)}>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
        {(title || duration) && (
          <time dateTime={meeting.started_at} className="tabular-nums">
            {[title ? date : null, duration].filter(Boolean).join(" · ")}
          </time>
        )}
        {about?.isTest && <Badge tone="neutral">{t("testMeeting")}</Badge>}
        {meeting.status !== "done" && <Badge tone={statusTone[meeting.status]}>{t(`status.${meeting.status}`)}</Badge>}
        {meeting.private && <Badge tone="neutral">{tg("private")}</Badge>}
        {meeting.forGroup && <span className="font-medium text-ink-2">{meeting.forGroup}</span>}
      </p>
      <h3 id={titleId} className="mt-1.5 flex items-start gap-2 text-[1.0625rem] leading-snug font-semibold tracking-[-0.01em] text-pretty text-ink">
        {opens ? (
          <AppLink
            href={`/orgs/${orgId}/mote/${meeting.id}`}
            data-card-link
            className="min-w-0 flex-1 rounded-sm text-ink no-underline wrap-anywhere after:absolute after:inset-0 after:rounded-lg after:content-[''] hover:no-underline focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-focus"
          >
            {title ?? date}
          </AppLink>
        ) : (
          <span className="min-w-0 flex-1 wrap-anywhere">{title ?? date}</span>
        )}
        {opens && <IconArrowRight size={16} aria-hidden="true" className="mt-[0.3rem] flex-none text-ink-3 transition-transform duration-200 ease-out group-hover/card:translate-x-0.5" />}
      </h3>
      {finished && content && <Takeaways items={content.takeaways} empty={t("cardNothing")} />}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-2 pt-4">
        <Attendees names={content?.attendees ?? []} />
        <span className="relative z-10 ml-auto flex flex-none items-center gap-1">
          {meeting.status === "live" && userId !== null && liveMeetingHref && (
            <ButtonLink href={liveMeetingHref(meeting.id)} variant="primary" size="sm" icon={<IconArrowRight size={16} />}>
              {t("toMeeting")}
            </ButtonLink>
          )}
          {meeting.status === "live" && endMeeting && canEndFromOrgPage(isAdmin ? "admin" : "member", mine) && (
            <ConfirmAction
              action={endMeeting}
              hidden={{ orgId, meetingId: meeting.id }}
              trigger={t("endMeeting")}
              triggerIcon={<IconStop size={16} />}
              triggerVariant="ghost"
              title={t("endMeetingTitle")}
              description={t("endMeetingText")}
              confirmLabel={t("endMeeting")}
              pendingLabel={t("ending")}
            />
          )}
          {meeting.status === "abandoned" && userId !== null && liveMeetingHref && canResume(meeting) && (
            <ButtonLink href={liveMeetingHref(meeting.id)} size="sm" icon={<IconPlay size={16} />}>
              {t("resume")}
            </ButtonLink>
          )}
          {/* No Google Doc ("Ladda upp", 0074): nothing to open here; the meeting page holds the notes. */}
          {!meeting.doc_id ? null : access(meeting) !== "open" && !mine ? (
            <DocAccessButton meetingId={meeting.id} docHref={docUrl(meeting.doc_id)} starter={starter(meeting)} email={viewerEmail} askOnly={access(meeting) === "ask"} />
          ) : (
            <a className={buttonVariants({ size: "sm", variant: "ghost" })} href={docUrl(meeting.doc_id)} target="_blank" rel="noopener noreferrer">
              {t("document")}
              <IconExternal size={16} />
              <span className="sr-only">{common("opensInNewTab")}</span>
            </a>
          )}
          {state === "allowed" && (
            <ConfirmAction
              action={deleteMeeting}
              hidden={{ orgId, meetingId: meeting.id }}
              trigger={t("deleteMeeting", { date: formatDateTime(meeting.started_at, locale) })}
              triggerIcon={<IconTrash size={18} />}
              triggerIconOnly
              triggerVariant="danger-ghost"
              title={t("deleteMeetingTitle")}
              description={t("deleteMeetingText")}
              confirmLabel={t("deleteMeetingConfirm")}
              pendingLabel={t("deleting")}
            />
          )}
        </span>
      </div>
    </article>
  );
}

/** An imported protocol: the same card, quieter, and not a link (it has no page in the app). */
function ImportCard({ card }: { card: ImportedCard }) {
  const t = useTranslations("org");
  const locale = useLocale() as Locale;
  const day = formatDay(card.date, undefined, locale);
  const titleId = `protokoll-${card.id}-titel`;
  return (
    <article aria-labelledby={titleId} data-slot="card" data-import-card className={cardBase}>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-3">
        <time dateTime={card.date} className="tabular-nums">
          {card.title ? day : null}
        </time>
        <span>{card.title ? "· " : ""}{t("cardImported")}</span>
      </p>
      <h3 id={titleId} className="mt-1.5 text-[1.0625rem] leading-snug font-semibold tracking-[-0.01em] text-pretty wrap-anywhere text-ink">
        {card.title ?? day}
      </h3>
      <Takeaways items={card.takeaways} empty={t("cardNothing")} />
      {card.attendees.length > 0 && (
        <div className="mt-auto pt-4">
          <Attendees names={card.attendees} />
        </div>
      )}
    </article>
  );
}

/**
 * At most three quiet lines; a decision carries a check. Lines, not a list: the cards are the
 * list's items, and a list in each would make every card a nested list.
 */
function Takeaways({ items, empty }: { items: Takeaway[]; empty: string }) {
  const t = useTranslations("org");
  if (!items.length) return <p className="mt-3 text-sm text-ink-3">{empty}</p>;
  return (
    <div className="mt-3 flex flex-col gap-1.5 text-sm leading-snug text-ink-2">
      {items.map((x, i) => (
        <p key={i} className="flex items-start gap-2" data-takeaway>
          {x.kind === "decision" ? (
            <IconCheck size={14} aria-hidden="true" className="mt-[0.2rem] flex-none text-green" />
          ) : (
            <span aria-hidden="true" className="mt-[0.2rem] flex size-3.5 flex-none items-center justify-center">
              <span className="size-1 rounded-full bg-ink-3" />
            </span>
          )}
          <span className="line-clamp-2 min-w-0 wrap-anywhere">
            <span className="sr-only">{t(`takeaway.${x.kind}`)}: </span>
            {x.text}
          </span>
        </p>
      ))}
    </div>
  );
}

/** "Anna Berg, Erik Lund, Sara Holm +2": the first names, the rest counted; all of them on hover and for screen readers. */
function Attendees({ names }: { names: string[] }) {
  const t = useTranslations("org");
  if (!names.length) return <span />;
  const shown = names.slice(0, ATTENDEES_SHOWN);
  const rest = names.length - shown.length;
  const all = names.join(", ");
  return (
    <p className="flex min-w-0 items-center gap-1.5 text-xs text-ink-3" title={all}>
      <IconUsers size={14} aria-hidden="true" className="flex-none" />
      <span className="sr-only">{t("cardPresent", { names: all })}</span>
      <span aria-hidden="true" className="min-w-0 truncate">
        {shown.join(", ")}
        {rest > 0 && (
          <Fragment>
            {" "}
            <span className="tabular-nums">{t("cardMore", { count: rest })}</span>
          </Fragment>
        )}
      </span>
    </p>
  );
}
