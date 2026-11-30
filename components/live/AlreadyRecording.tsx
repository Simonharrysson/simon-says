import { useLocale, useTranslations } from "next-intl";
import { buttonVariants } from "@/components/ui/button";
import { IconArrowRight } from "@/components/ui/icons";
import { formatClock } from "@/lib/format";
import type { Locale } from "@/lib/i18n/config";
import { cn } from "@/lib/utils";

/**
 * The start screen when the förening's meeting is already being recorded by someone else
 * (one running meeting per förening): never a second recording, but "Följ med" to the meeting's
 * own live page, which says whether it is recorded right now and offers to continue or take over
 * there (an explicit click). Shown only for a meeting the viewer may see (read as them, RLS); the
 * starter's name likewise.
 */
export function AlreadyRecording({
  orgName,
  orgHref,
  meetingHref,
  starterName,
  startedAt,
}: {
  orgName: string;
  orgHref: string;
  meetingHref: string;
  /** Null: not known to this viewer. */
  starterName: string | null;
  startedAt: string;
}) {
  const t = useTranslations("live.running");
  const locale = useLocale() as Locale;
  return (
    <div className="mx-auto flex w-full max-w-[36rem] flex-col gap-6 px-gutter pt-[clamp(1.5rem,8vh,5rem)] pb-12">
      <section data-card className="flex flex-col gap-6 rounded-lg bg-surface p-[clamp(1.5rem,4vw,2.5rem)] shadow-panel motion-safe:animate-panel-in" aria-labelledby="running-title">
        <div className="flex flex-col gap-2">
          <p className="text-ink-2">{orgName}</p>
          <h1 id="running-title" className="text-2xl text-balance wrap-anywhere">
            {starterName ? t("title", { name: starterName }) : t("titleUnknown")}
          </h1>
          <p className="text-ink-2 text-pretty">{t("text", { org: orgName, time: formatClock(startedAt, locale) })}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <a className={cn(buttonVariants({ variant: "primary", size: "lg" }), "max-sm:w-full")} href={meetingHref}>
            {t("join")}
            <IconArrowRight size={18} aria-hidden="true" />
          </a>
          <a className={cn(buttonVariants({ variant: "ghost", size: "lg" }), "max-sm:w-full")} href={orgHref}>
            {t("back", { org: orgName })}
          </a>
        </div>
      </section>
    </div>
  );
}
