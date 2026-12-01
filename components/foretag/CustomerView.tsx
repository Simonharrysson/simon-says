import { useLocale, useTranslations } from "next-intl";
import { CustomerDetail } from "@/components/customers/CustomerDetail";
import { detailMeetings, type DetailMeeting } from "@/lib/customers/detail";
import { CustomerSettings } from "@/components/customers/CustomerSettings";
import { RebuildOnOpen } from "@/components/customers/RebuildOnOpen";
import { AppLink } from "@/components/ui/AppLink";
import type { FormAction } from "@/components/ui/ConfirmAction";
import { IconArrowLeft } from "@/components/ui/icons";
import { ListRow } from "@/components/ui/ListRow";
import { Panel } from "@/components/ui/Panel";
import { NoticeBanner } from "@/components/views/NoticeBanner";
import type { CustomerCard } from "@/lib/customers/cards";
import { formatDateTime } from "@/lib/format";
import type { Locale } from "@/lib/i18n/config";
import type { Notice } from "@/lib/ui/messages";

// A customer's page (0050; every customer since 0085): the same detail as the Kunder card opens
// (the brief, dated facts from the notes with "Gjort", every meeting with ▶), the open tasks from
// its Simon Says meetings, and for admins its name, website and logo.

export function CustomerView({
  orgId,
  card,
  meetings,
  openTasks,
  notice,
  rename,
  stale,
}: {
  orgId: string;
  card: CustomerCard;
  /** The customer's own meetings the viewer can see (calendar and Simon Says). */
  meetings: DetailMeeting[];
  openTasks: { meeting_id: string; id: string; text: string; owner: string | null; due: string | null }[];
  notice: Notice | null;
  /** Admins only (0050: customers are changed by admins). */
  rename: FormAction | null;
  /** The briefs are being rebuilt: the dated lines are held back. */
  stale: boolean;
}) {
  const t = useTranslations("foretag.customers");
  const locale = useLocale() as Locale;
  const started = new Map(meetings.map((m) => [m.id, m.date]));
  return (
    <div className="mx-auto flex w-full max-w-[48rem] flex-col gap-6 px-gutter">
      <AppLink className="inline-flex items-center gap-1 self-start text-sm text-ink-3 no-underline hover:text-ink" href={`/orgs/${orgId}?flik=kunder`}>
        <IconArrowLeft size={16} />
        {t("back")}
      </AppLink>
      <NoticeBanner notice={notice} />
      <RebuildOnOpen orgId={orgId} stale={stale} />

      <Panel as="div">
        <CustomerDetail orgId={orgId} card={card} meetings={detailMeetings(card.detail, meetings)} showLines={!stale} headingLevel={1} />
      </Panel>

      {openTasks.length > 0 && (
        <Panel flush title={t("tasksTitle")} titleId="tasks-title">
          <ul aria-labelledby="tasks-title">
            {openTasks.map((r) => (
              <ListRow
                key={`${r.meeting_id}:${r.id}`}
                href={`/orgs/${orgId}/mote/${r.meeting_id}`}
                title={r.text}
                meta={
                  <>
                    {[r.owner, r.due ? t("due", { due: r.due }) : null].filter(Boolean).join(" · ")}
                    {(r.owner || r.due) && " · "}
                    {t("fromMeeting", { day: formatDateTime(started.get(r.meeting_id) ?? "", locale) })}
                  </>
                }
              />
            ))}
          </ul>
        </Panel>
      )}

      {rename && card.id && (
        <Panel title={t("settingsTitle")} titleId="customer-settings-title">
          <CustomerSettings orgId={orgId} customerId={card.id} name={card.name} website={card.website} rename={rename} subject={card.brief?.subject ?? null} />
        </Panel>
      )}
    </div>
  );
}
