"use client";

import { useTranslations } from "next-intl";
import { useId } from "react";
import { Presence, PresenceDiv } from "@/components/motion/Presence";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

/** The prepared agenda the start screen found for this meeting (0096): its id and points, in order. */
export interface PreparedStartInfo {
  id: string;
  labels: string[];
}

/**
 * The start screen's prepared agenda (Förbered möte, 0096): its points, and "Starta med den", on
 * by default (preselected). Off: the meeting starts with the template instead. Plain text inside
 * the consent card (a card here would be a box in a box); the points sit on a tint.
 */
export function PreparedStart({ prepared, on, onChange, disabled }: { prepared: PreparedStartInfo; on: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  const t = useTranslations("live.notes.prepared");
  const id = useId();
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id={`${id}-title`} className="text-lg tracking-[-0.02em]">
          {t("title")}
        </h2>
        <span className="text-sm text-ink-3">{t("count", { count: prepared.labels.length })}</span>
      </div>
      <ol aria-label={t("title")} className={cn("flex flex-col gap-1 rounded-md bg-sunk px-4 py-3 text-sm transition-opacity duration-200", !on && "opacity-50")}>
        {prepared.labels.map((label, i) => (
          <li key={`${i}-${label}`} className="flex gap-2 wrap-anywhere">
            <span className="w-5 flex-none text-right font-mono text-ink-3" aria-hidden>
              {i + 1}.
            </span>
            <span>{label}</span>
          </li>
        ))}
      </ol>
      <div className="grid grid-cols-[1fr_auto] items-center gap-x-4 text-sm">
        <label htmlFor={`${id}-switch`} className="cursor-pointer font-medium">
          {t("use")}
        </label>
        <Switch id={`${id}-switch`} checked={on} onCheckedChange={(v) => onChange(v === true)} disabled={disabled} />
      </div>
      <Presence>
        {!on && (
          <PresenceDiv key="off">
            <p className="text-sm text-ink-3">{t("off")}</p>
          </PresenceDiv>
        )}
      </Presence>
    </section>
  );
}
