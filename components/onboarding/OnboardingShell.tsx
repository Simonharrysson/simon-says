"use client";

import { AppLink } from "@/components/ui/AppLink";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { IconArrowLeft, IconArrowRight, IconCheck } from "@/components/ui/icons";
import { stepCopy, stepIdsFor, type GuideContext, type StepId } from "@/lib/onboarding/steps";
import { cn } from "@/lib/utils";
import { OrgIcon } from "./OrgIcon";

// Kom igång (todo #5): the calm frame around one step at a time. A thin progress rail, one part per
// step (done = ink, skipped = grey, here = blue, springing to ink when it gets done right here; never dots) with each step's short name under it
// (whole words, wrapping to a second line on a phone, never cut), the step's title, its content sliding in
// (from the right going forward, from the left going back; never on a page load; off with reduced motion) and one footer:
// Tillbaka · Hoppa över · the step's primary action.

export type ShellStep = StepId | "klart";

export interface OnboardingShellProps {
  /** Whose steps (the org's kind and chosen preset, 0073); a förening's by default. */
  ctx?: GuideContext;
  orgName: string;
  orgHref: string;
  logoUrl?: string | null;
  step: ShellStep;
  done: StepId[];
  skipped: StepId[];
  /** Jump to a step from the progress rail. */
  onGo?: (step: StepId) => void;
  /** Which way the last move went: the slide's direction. */
  direction?: "forward" | "back";
  /** The step's title and one-line lead. */
  title: ReactNode;
  lead?: ReactNode;
  /** A quiet line under the lead (a done step: where its setting lives now). */
  note?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}

export function OnboardingShell(p: OnboardingShellProps) {
  const t = useTranslations("onboarding");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  // A new step moves focus to its heading (the pressed button is gone); not on first load.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [p.step]);
  const ids = stepIdsFor(p.ctx);
  const index = p.step === "klart" ? ids.length : ids.indexOf(p.step);
  // The step a page load opens on is there at first paint (no slide); only a move between steps
  // slides. Back from Google's consent, the step's own moment then plays on a still page.
  const firstStep = useRef(p.step);
  const moved = useRef(false);
  if (p.step !== firstStep.current) moved.current = true;

  return (
    <div className="mx-auto flex w-full max-w-[40rem] flex-col gap-8 px-gutter">
      <header className="flex flex-col gap-5">
        <div className="flex items-center justify-between gap-4">
          <AppLink className="inline-flex min-h-11 items-center gap-2 text-sm text-ink-3 no-underline hover:text-ink md:min-h-0" href={p.orgHref}>
            <OrgIcon name={p.orgName} src={p.logoUrl} size="xs" />
            <span className="wrap-anywhere">{p.orgName}</span>
          </AppLink>
          <AppLink className="inline-flex min-h-11 items-center text-sm text-ink-3 no-underline hover:text-ink md:min-h-0" href={p.orgHref}>
            {t("shell.later")}
          </AppLink>
        </div>
        <Progress ctx={p.ctx} step={p.step} done={p.done} skipped={p.skipped} onGo={p.onGo} />
      </header>

      <div key={p.step} className={cn("flex flex-col gap-8", moved.current && (p.direction === "back" ? "animate-step-back" : "animate-step-in"))}>
        <div className="flex flex-col gap-2">
          {p.step !== "klart" && (
            <p className="text-sm text-ink-3" aria-hidden="true">
              {t("shell.stepOf", { n: index + 1, total: ids.length })}
            </p>
          )}
          <h1 ref={headingRef} tabIndex={-1} className="text-2xl focus:outline-none">
            {p.title}
          </h1>
          {p.lead && <div className="max-w-[34rem] text-ink-2">{p.lead}</div>}
          {p.note && (
            <p className="flex max-w-[34rem] items-start gap-2 text-sm text-ink-3">
              <IconCheck size={16} className="mt-0.5 flex-none text-green" />
              <span>{p.note}</span>
            </p>
          )}
        </div>
        {p.children}
      </div>
      {p.footer}
    </div>
  );
}

function Progress({ ctx, step, done, skipped, onGo }: { ctx?: GuideContext; step: ShellStep; done: StepId[]; skipped: StepId[]; onGo?: (s: StepId) => void }) {
  const t = useTranslations("onboarding");
  const ids = stepIdsFor(ctx);
  return (
    <ol className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${ids.length}, minmax(0, 1fr))` }} aria-label={t("shell.label")}>
      {ids.map((id, i) => {
        const s = { id };
        const copy = stepCopy(id, ctx);
        const here = s.id === step;
        const isDone = done.includes(s.id);
        const isSkipped = !isDone && skipped.includes(s.id);
        const state = t(here ? "shell.stateNow" : isDone ? "shell.stateDone" : isSkipped ? "shell.stateSkipped" : "shell.stateTodo");
        const bar = (
          <>
            <span
              aria-hidden="true"
              className={cn(
                "relative block h-1 w-full overflow-hidden rounded-full transition-colors duration-200 ease-out",
                here ? "bg-blue" : isDone ? "bg-ink" : isSkipped ? "bg-rail" : "bg-line",
              )}
            >
              {/* Ink over every done part (unseen on the ink of a done part): a step that gets done
                  while here (connected, saved) springs to done; a done step visited again just is. */}
              <span
                data-done-fill={isDone ? "" : undefined}
                className={cn(
                  "absolute inset-0 origin-left rounded-full bg-ink transition-transform duration-(--dur-press) ease-(--ease-press) motion-reduce:transition-none",
                  isDone ? "scale-x-100" : "scale-x-0",
                )}
              />
            </span>
            <span className={cn("mt-2 block min-h-[2lh] text-left text-2xs leading-tight hyphens-auto wrap-break-word md:min-h-0", here ? "font-medium text-ink" : "text-ink-3")}>
              {t(`steps.${copy}.short`)}
            </span>
            <span className="sr-only">
              {t("shell.stepState", { n: i + 1, title: t(`steps.${copy}.title`), state })}
            </span>
          </>
        );
        return (
          <li key={s.id} aria-current={here ? "step" : undefined}>
            {onGo ? (
              <button type="button" onClick={() => onGo(s.id)} className="block w-full cursor-pointer rounded-sm py-1 hover:[&>span:first-child]:opacity-70 max-md:min-h-11">
                {bar}
              </button>
            ) : (
              <div className="py-1">{bar}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** The step's footer: back on the left; skip and the primary action on the right. */
export function StepFooter({
  onBack,
  onSkip,
  onNext,
  nextLabel,
  skipLabel,
  busy,
  nextDisabled,
}: {
  onBack?: () => void;
  onSkip?: () => void;
  onNext?: () => void;
  nextLabel?: string;
  skipLabel?: string;
  busy?: boolean;
  nextDisabled?: boolean;
}) {
  const t = useTranslations("onboarding");
  // A press before hydration does nothing (the handlers aren't there yet): wait, as the folder card does.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-6 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
      <div>
        {onBack && (
          <Button variant="ghost" icon={<IconArrowLeft size={18} />} onClick={onBack} disabled={busy || !ready} className="max-[30rem]:w-full">
            {t("shell.back")}
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 max-[30rem]:flex-col-reverse max-[30rem]:items-stretch">
        {onSkip && (
          <Button variant="ghost" onClick={onSkip} disabled={busy || !ready}>
            {skipLabel ?? t("shell.skip")}
          </Button>
        )}
        {onNext && (
          <Button variant="primary" onClick={onNext} loading={busy} disabled={nextDisabled || !ready}>
            <span className="inline-flex items-center gap-2 whitespace-nowrap">
              {nextLabel ?? t("shell.next")}
              <IconArrowRight size={18} />
            </span>
          </Button>
        )}
      </div>
    </div>
  );
}
