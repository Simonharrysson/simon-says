import { useLocale, useTranslations } from "next-intl";
import { EmptyState } from "@/components/ui/EmptyState";
import { ListRow } from "@/components/ui/ListRow";
import { Panel, panelIntroClass, panelPadClass } from "@/components/ui/Panel";
import type { AudioMeetingRow } from "@/lib/admin/audio";
import { formatDuration, formatMeetingDate } from "@/lib/format";
import { intlTag, toLocale } from "@/lib/i18n/config";

export const ADMIN_AUDIO_PATH = "/admin/ljud";

/** "1,2 MB" */
export function formatMegabytes(bytes: number, tag: string): string {
  return new Intl.NumberFormat(tag, { style: "unit", unit: "megabyte", maximumFractionDigits: 1 }).format(bytes / 1_000_000);
}

/** Insikter's list of the latest meetings with saved audio (0079): each opens its player. */
export function AudioList({ rows }: { rows: AudioMeetingRow[] }) {
  const t = useTranslations("admin");
  const locale = toLocale(useLocale());
  const tag = intlTag(locale);
  return (
    <Panel title={t("audioTitle")} titleId="admin-audio" flush>
      <p className={`${panelIntroClass} text-sm text-ink-3`}>{t("audioIntro")}</p>
      {rows.length === 0 ? (
        <div className={panelPadClass}>
          <EmptyState title={t("audioEmpty")}>{t("audioEmptyText")}</EmptyState>
        </div>
      ) : (
        <ul aria-labelledby="admin-audio" className="pb-2">
          {rows.map((r) => {
            const date = formatMeetingDate(r.startedAt, new Date(), locale);
            return (
              <ListRow
                key={r.meetingId}
                href={`${ADMIN_AUDIO_PATH}/${r.meetingId}`}
                title={r.title || t("audioUntitled", { date })}
                meta={t("audioMeta", {
                  org: r.orgName,
                  date,
                  length: formatDuration(Math.round(r.audioMs / 1000), locale),
                  size: formatMegabytes(r.bytes, tag),
                })}
              />
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
