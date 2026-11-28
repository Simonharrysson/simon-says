"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { ButtonLink, Button } from "@/components/ui/button";
import { IconArrowRight } from "@/components/ui/icons";
import { handled, resumeStep, stepCopyKey, stepIdsFor, stepNumber, type OnboardingKind, type OnboardingState } from "@/lib/onboarding/steps";
import { cn } from "@/lib/utils";

// The org page's "Kom igång n/6" card (admins, until every step is handled or it is hidden): a
// förening's six steps, or a Företag's "Fortsätt konfigurera (n av 5)" (0071).

export function KomIgangCard({ orgId, state, onDismiss, kind = "forening" }: { orgId: string; state: OnboardingState; onDismiss?: () => Promise<unknown>; kind?: OnboardingKind }) {
  const t = useTranslations("onboarding");
  const [hiding, setHiding] = useState(false);
  const ids = stepIdsFor(kind);
  const company = kind === "foretag";
  const n = handled(state, kind).length;
  const next = resumeStep(state, kind);
  const nextTitle = next ? t(`${stepCopyKey(next, kind)}.title`) : null;
  const href = `/orgs/${orgId}/kom-igang${next ? `?steg=${stepNumber(next, kind)}` : "?steg=klart"}`;
  const cardKey = company ? "foretag.card" : "card";
  return (
    <section data-card aria-labelledby="kom-igang-title" className="flex flex-col gap-4 rounded-lg bg-surface p-6 shadow-panel">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="kom-igang-title" className="text-lg">
          {company ? (
            t("foretag.card.title", { n, total: ids.length })
          ) : (
            <>
              {t("card.title")} <span className="font-normal text-ink-3">{n}/{ids.length}</span>
            </>
          )}
        </h2>
        {nextTitle && <p className="text-sm text-ink-3">{t("card.next", { title: nextTitle })}</p>}
      </div>
      <div
        className="grid gap-1.5"
        style={{ gridTemplateColumns: `repeat(${ids.length}, minmax(0, 1fr))` }}
        role="progressbar"
        aria-label={t(company ? "foretag.card.label" : "card.title")}
        aria-valuemin={0}
        aria-valuemax={ids.length}
        aria-valuenow={n}
        aria-valuetext={t("card.progress", { n, total: ids.length })}
      >
        {ids.map((id) => (
          <span key={id} className={cn("h-1 rounded-full transition-colors duration-200 ease-out", state.done.includes(id) ? "bg-ink" : state.skipped.includes(id) ? "bg-rail" : "bg-line")} />
        ))}
      </div>
      <p className="max-w-[60ch] text-sm text-ink-2">
        {t(`${cardKey}.text`)}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <ButtonLink href={href} variant="primary" size="sm" icon={<IconArrowRight size={16} />}>
          {n === 0 ? t(`${cardKey}.start`) : t("card.continue")}
        </ButtonLink>
        {onDismiss && (
          <Button
            variant="ghost"
            size="sm"
            loading={hiding}
            onClick={async () => {
              setHiding(true);
              await onDismiss().catch(() => null);
              setHiding(false);
            }}
          >
            {t("card.hide")}
          </Button>
        )}
      </div>
    </section>
  );
}
