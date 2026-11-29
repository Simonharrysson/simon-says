import { useLocale, useTranslations } from "next-intl";
import { IconDoc, IconExternal } from "@/components/ui/icons";
import { formatAgo, formatClock } from "@/lib/format";
import type { DocHealth } from "@/lib/ui/live-status";
import { cn } from "@/lib/utils";

/**
 * The meeting's Google Doc: the real output. Opens in a new tab. The card also answers
 * "is the Doc up to date?" at a glance: green = fresh, grey = behind, red = needs a login.
 */
export function DocLink({
  url,
  title,
  lastUpdatedAt,
  updatedMinutesAgo,
  health = "ok",
  pending,
  pausedForening,
  bare,
}: {
  url: string | null;
  title: string;
  /** ISO time of the last successful notes write. */
  lastUpdatedAt?: string | null;
  /** Whole minutes since that write (the caller ticks it), for "för 2 min sedan". */
  updatedMinutesAgo?: number | null;
  health?: DocHealth;
  /** Doc not created yet (meeting starting). */
  pending?: boolean;
  /** 0070: paused because the förening's Drive account needs renewing (not a new sign-in). */
  pausedForening?: boolean;
  /** Inside the live surface: a row, no frame of its own. */
  bare?: boolean;
}) {
  const t = useTranslations("live.doc");
  const locale = useLocale();
  let tone = "rail";
  let meta: string;
  if (pending) meta = t("creating");
  else if (health === "paused") {
    tone = "red";
    meta = pausedForening ? t("pausedForening") : t("paused");
  } else if (health === "stale") {
    meta = lastUpdatedAt
      ? t("staleAt", { time: formatClock(lastUpdatedAt, locale) })
      : t("staleNone");
  } else if (lastUpdatedAt) {
    tone = "green";
    meta = t("updated", { when: updatedMinutesAgo != null ? formatAgo(updatedMinutesAgo, locale) : t("at", { time: formatClock(lastUpdatedAt, locale) }) });
  } else meta = t("first");

  const inner = (
    <>
      <span className="grid size-11 place-items-center rounded-md bg-blue-wash text-blue" aria-hidden="true">
        <IconDoc size={22} />
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-semibold">{title}</span>
        <span className={cn("inline-flex items-center gap-2 text-sm text-ink-2", tone === "green" && "text-green", tone === "red" && "font-semibold text-red")}>
          {meta}
        </span>
      </span>
      {url && (
        <span className="inline-flex items-center gap-1 text-sm font-semibold text-blue">
          {t("open")}
          <IconExternal size={16} />
        </span>
      )}
    </>
  );
  return url && !pending ? (
    <a className={cn("grid grid-cols-[auto_1fr_auto] items-center gap-4 px-6 py-4 text-ink no-underline transition-[background-color,box-shadow] duration-200 ease-out hover:no-underline", bare ? "hover:bg-sunk" : "rounded-lg bg-surface shadow-panel hover:shadow-[0_0_0_1px_var(--rail)]")} href={url} target="_blank" rel="noopener noreferrer">
      {inner}
      <span className="sr-only">{t("newTab")}</span>
    </a>
  ) : (
    <div className={cn("grid grid-cols-[auto_1fr_auto] items-center gap-4 px-6 py-4 text-ink no-underline opacity-70", !bare && "rounded-lg bg-surface shadow-panel")} aria-busy={pending || undefined}>
      {inner}
    </div>
  );
}
