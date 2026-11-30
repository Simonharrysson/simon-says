import { useLocale, useTranslations } from "next-intl";
import { ButtonLink } from "@/components/ui/button";
import { ConfirmAction, type FormAction } from "@/components/ui/ConfirmAction";
import { Banner } from "@/components/ui/Banner";
import { IconExternal, IconTrash } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { Panel } from "@/components/ui/Panel";
import { NoticeBanner } from "@/components/views/NoticeBanner";
import { clockTime, longDay, shortDay } from "@/lib/privat/format";
import { sinceLastOrder, type SinceLastItem } from "@/lib/privat/since-last";
import type { Notice } from "@/lib/ui/messages";
import { cn } from "@/lib/utils";
import { TaskList, type TaskItem } from "./TaskList";

export interface PrivatMeetingSummary {
  summary: string;
  decisions: string[];
  facts: string[];
  questions: string[];
  sinceLast: SinceLastItem[];
}

import type { SummaryStatus } from "@/lib/privat/status";
export type { SummaryStatus };

/**
 * /privat/mote/<id>: one recording and its summary (what the e-mail said, with the tasks tickable).
 * "Radera inspelningen" removes its notes, transcript, summary and tasks.
 */
export function PrivatMeetingView({
  meetingId,
  context,
  startedAt,
  status,
  summary,
  tasks,
  docUrl,
  notice,
  toggle,
  deleteMeeting,
  retry,
}: {
  meetingId: string;
  context: { id: string; name: string };
  startedAt: string;
  status: SummaryStatus;
  summary: PrivatMeetingSummary | null;
  /** `mine`: the user's own task (0080), listed first under "Mina"; the rest with their owners. */
  tasks: (TaskItem & { mine?: boolean })[];
  docUrl: string | null;
  notice: Notice | null;
  toggle: (taskId: string, done: boolean) => Promise<boolean>;
  deleteMeeting: FormAction;
  /** "Försök igen" when the summary failed: writes it (and mails it) again. */
  retry?: FormAction;
}) {
  const t = useTranslations("privat.meeting");
  const locale = useLocale() === "en" ? "en" : "sv";
  const section = (key: string, title: string, items: string[]) =>
    items.length > 0 && (
      <Panel title={title} titleId={`${key}-title`}>
        <ul aria-labelledby={`${key}-title`} className="flex list-dash flex-col gap-2 pl-[1.1rem] marker:text-ink-3">
          {items.map((t) => (
            <li key={t} className="wrap-anywhere">
              {t}
            </li>
          ))}
        </ul>
      </Panel>
    );
  const since = summary ? sinceLastOrder(summary.sinceLast) : [];
  return (
    <div className="mx-auto flex w-full max-w-[44rem] flex-col gap-6 px-gutter">
      <PageHeader
        back={{ href: `/privat/${context.id}`, label: context.name }}
        title={`${context.name} · ${shortDay(startedAt, locale)}`}
        meta={<p className="text-ink-2 first-letter:uppercase">{t("when", { day: longDay(startedAt, locale), time: clockTime(startedAt, locale) })}</p>}
        actions={
          docUrl && (
            <ButtonLink href={docUrl} target="_blank" rel="noopener noreferrer" variant="secondary" icon={<IconExternal size={18} />}>
              {t("googleDoc")}
            </ButtonLink>
          )
        }
      />
      <NoticeBanner notice={notice} />

      {status === "pending" && (
        <Banner tone="info" title={t("pendingTitle")} live={false}>
          {t("pendingText")}
        </Banner>
      )}
      {status === "none" && (
        <Banner tone="neutral" title={t("noneTitle")} live={false}>
          {t("noneText")}
        </Banner>
      )}
      {status === "failed" && (
        <Banner
          tone="warning"
          title={t("failedTitle")}
          live={false}
          action={
            retry && (
              <form action={retry}>
                <input type="hidden" name="meetingId" value={meetingId} />
                <SubmitButton pendingLabel={t("retrying")}>{t("retry")}</SubmitButton>
              </form>
            )
          }
        >
          {t("failedText")}
        </Banner>
      )}

      {summary && (
        <Panel title={t("summaryTitle")} titleId="summary-title">
          <p className="text-ink-2">{summary.summary}</p>
        </Panel>
      )}
      {tasks.length > 0 && (
        <Panel title={t("tasksTitle")} titleId="tasks-title">
          <MeetingTasks tasks={tasks} toggle={toggle} />
        </Panel>
      )}
      {summary && section("decisions", t("decisionsTitle"), summary.decisions)}
      {summary && section("questions", t("questionsTitle"), summary.questions)}
      {since.length > 0 && (
        <Panel title={t("sinceTitle")} titleId="since-title">
          <ul aria-labelledby="since-title" className="flex flex-col gap-2">
            {since.map((s) => (
              <li key={s.taskId} className="flex flex-wrap items-baseline justify-between gap-x-4">
                <span className="wrap-anywhere">
                  {s.text}
                  {s.owner && <span className="text-ink-3"> ({s.owner})</span>}
                </span>
                <span className={cn("text-sm font-medium", s.status === "done" ? "text-green" : "text-ink-3")}>{t(`status.${s.status}`)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {summary && section("facts", t("factsTitle"), summary.facts)}

      <div>
        <ConfirmAction
          action={deleteMeeting}
          hidden={{ meetingId, contextId: context.id }}
          trigger={t("delete")}
          triggerIcon={<IconTrash size={16} />}
          title={t("deleteTitle")}
          description={
            <p>
              {t("deleteText")}
              {docUrl ? ` ${t("deleteDocTrashed")}` : ""}
            </p>
          }
          confirmLabel={t("delete")}
          pendingLabel={t("deleting")}
        />
      </div>
    </div>
  );
}

/**
 * "Uppgifter från mötet": the user's own tasks first ("Mina", only these reach Mina uppgifter), then
 * the rest with who took them on, or "Ingen ansvarig" for one nobody took on. One list when none are
 * the user's. Sub-headings and row dividers only: no box inside the card.
 */
function MeetingTasks({ tasks, toggle }: { tasks: (TaskItem & { mine?: boolean })[]; toggle: (taskId: string, done: boolean) => Promise<boolean> }) {
  const t = useTranslations("privat.meeting");
  const mine = tasks.filter((x) => x.mine === true).map((x) => ({ ...x, owner: null }));
  const rest = tasks.filter((x) => x.mine !== true).map((x) => (x.owner ? x : { ...x, meta: t("noOwner") }));
  if (!mine.length) return <TaskList tasks={rest} toggle={toggle} label={t("tasksLabel")} />;
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h3 className="text-sm font-medium text-ink-2">{t("mineTitle")}</h3>
        <TaskList tasks={mine} toggle={toggle} label={t("mineTitle")} />
      </div>
      {rest.length > 0 && (
        <div>
          <h3 className="text-sm font-medium text-ink-2">{t("othersTitle")}</h3>
          <TaskList tasks={rest} toggle={toggle} label={t("othersLabel")} />
        </div>
      )}
    </div>
  );
}
