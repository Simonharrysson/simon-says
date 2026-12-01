import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { IconArrowRight } from "@/components/ui/icons";
import { shortDate } from "@/lib/customers/date";
import { cn } from "@/lib/utils";
import { RebuildOnOpen } from "./RebuildOnOpen";

// Översikt in an org with Kunder (0085): one quiet row that points to Kunder, where the customers
// live. Never a second copy of the grid.

export async function CustomersPointer({ orgId, count, latest, stale = false, now = new Date() }: { orgId: string; count: number; latest: { name: string; date: string } | null; stale?: boolean; now?: Date }) {
  const t = await getTranslations("foretag.customers");
  const locale = await getLocale();
  return (
    <>
    <RebuildOnOpen orgId={orgId} stale={stale} />
    <Link
      href={`/orgs/${orgId}?flik=kunder`}
      data-slot="card"
      className={cn(
        "group/pointer flex items-center gap-4 rounded-lg bg-surface px-5 py-4 text-ink no-underline shadow-panel",
        "transition-[translate,box-shadow,scale] duration-200 ease-out hover:shadow-lift motion-safe:hover:-translate-y-0.5 motion-safe:active:scale-[0.99]",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
      )}
    >
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{t("pointerTitle")}</span>
        <span className="block truncate text-sm text-ink-3">
          {/* Never "0" while the briefs are being read: they rebuild in the background (RebuildOnOpen). */}
          {stale && count === 0 ? t("updating") : t("pointerCount", { count })}
          {latest ? ` · ${t("pointerLatest", { name: latest.name, date: shortDate(latest.date, locale, now) })}` : ""}
        </span>
      </span>
      <span className="sr-only">{t("pointerOpen")}</span>
      <IconArrowRight size={18} className="flex-none text-ink-3 transition-transform duration-150 ease-out group-hover/pointer:translate-x-[3px] group-hover/pointer:text-ink" />
    </Link>
    </>
  );
}
