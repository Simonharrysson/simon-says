"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { ButtonLink, Button } from "@/components/ui/button";
import { IconArrowRight, IconMic, IconX } from "@/components/ui/icons";
import { handled, resumeStep, stepCopy, stepIdsFor, stepNumber, type GuideContext, type OnboardingState } from "@/lib/onboarding/steps";
import { cn } from "@/lib/utils";
import { VOICE_HINT_COOKIE } from "@/lib/voice/consent";

// The org page's "Kom igång" card (admins, until every step is handled or it is hidden): "Kom igång"
// before the first step, then "Fortsätt konfigurera (n av N)". Every org (0073): a förening on its
// page, a Företag on its Möten tab; the steps follow the org's kind and chosen preset.

export function KomIgangCard({
  orgId,
  state,
  onDismiss,
  kind = "forening",
  voiceHint = false,
}: {
  orgId: string;
  state: OnboardingState;
  onDismiss?: () => Promise<unknown>;
  kind?: GuideContext["kind"];
  /** Röster (0081): a quiet line asking this admin to add their own voice (not a counted step). */
  voiceHint?: false | "add" | "stale";
}) {
  const t = useTranslations("onboarding");
  const [hiding, setHiding] = useState(false);
  const [hintShown, setHintShown] = useState(Boolean(voiceHint));
  const ctx: GuideContext = { kind, preset: state.preset ?? null };
  const ids = stepIdsFor(ctx);
  const n = handled(state, ctx).length;
  const next = resumeStep(state, ctx);
  const nextTitle = next ? t(`steps.${stepCopy(next)}.title`) : null;
  const href = `/orgs/${orgId}/kom-igang${next ? `?steg=${stepNumber(next, ctx)}` : "?steg=klart"}`;
  return (
    <section data-card aria-labelledby="kom-igang-title" className="flex flex-col gap-4 rounded-lg bg-surface p-6 shadow-panel">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="kom-igang-title" className="text-lg">
          {n === 0 ? t("card.title") : t("card.continueTitle", { n, total: ids.length })}
        </h2>
        {nextTitle && <p className="text-sm text-ink-3">{t("card.next", { title: nextTitle })}</p>}
      </div>
      <div
        className="grid gap-1.5"
        style={{ gridTemplateColumns: `repeat(${ids.length}, minmax(0, 1fr))` }}
        role="progressbar"
        aria-label={t("card.title")}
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
        {t("card.text")}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <ButtonLink href={href} variant="primary" size="sm" icon={<IconArrowRight size={16} />}>
          {n === 0 ? t("card.start") : t("card.continue")}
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
      {hintShown && (
        // A row under a divider, never a box in the card; hidden for a year by its own cookie.
        <div className="-mx-6 -mb-6 flex items-center gap-3 border-t border-line px-6 py-3 text-sm text-ink-2">
          <IconMic size={16} aria-hidden="true" className="flex-none text-ink-3" />
          <p className="min-w-0 flex-1">
            {t(voiceHint === "stale" ? "card.voiceHintStale" : "card.voiceHint")}{" "}
            <a href="/installningar#rost" className="font-medium whitespace-nowrap">
              {t(voiceHint === "stale" ? "card.voiceHintStaleGo" : "card.voiceHintGo")}
            </a>
          </p>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon={<IconX size={16} />}
            onClick={() => {
              try {
                document.cookie = `${VOICE_HINT_COOKIE}=0; path=/; max-age=31536000; samesite=lax`;
              } catch {
                /* blocked cookies: hidden for this visit only */
              }
              setHintShown(false);
            }}
          >
            {t("card.voiceHintHide")}
          </Button>
        </div>
      )}
    </section>
  );
}
