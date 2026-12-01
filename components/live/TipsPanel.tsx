"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import { Presence, PresenceLi } from "@/components/motion/Presence";
import { IconX } from "@/components/ui/icons";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

export type LiveTipKind = "question" | "risk" | "idea" | "next";
export interface LiveTip {
  id: string;
  kind: LiveTipKind;
  text: string;
}

/**
 * "Tips från Claude" (private): a few short pointers for the person running the meeting, on their
 * screen only (never in the Doc, the notes or any mail). One line each, one tap to dismiss, and a
 * switch to turn them off (remembered by the page). Quiet: a hairline above, no frame.
 */
export function TipsPanel({
  on,
  onToggle,
  tips,
  onDismiss,
  paused,
  divided,
}: {
  on: boolean;
  onToggle: (on: boolean) => void;
  tips: LiveTip[];
  onDismiss: (id: string) => void;
  /** The meeting is paused: no new tips. */
  paused?: boolean;
  divided?: boolean;
}) {
  const t = useTranslations("live.tips");
  const switchId = useId();
  return (
    <section className={cn("flex flex-col", divided && "border-t border-line")} aria-labelledby={`${switchId}-title`}>
      <div className="flex items-center justify-between gap-3 px-6 pt-4 pb-3">
        <h2 id={`${switchId}-title`} className="text-base font-semibold tracking-[-0.01em]">
          {t("title")}
        </h2>
        <label htmlFor={switchId} className="flex cursor-pointer items-center gap-2 text-sm text-ink-3">
          {t("toggle")}
          <Switch id={switchId} checked={on} onCheckedChange={(v) => onToggle(v === true)} />
        </label>
      </div>
      {on && (
        <>
          {tips.length === 0 ? (
            <p className="px-6 pb-4 text-sm text-ink-3">{paused ? t("paused") : t("empty")}</p>
          ) : (
            <ul aria-label={t("listLabel")} className="pb-2">
              <Presence>
                {tips.map((tip) => (
                  <PresenceLi key={tip.id}>
                    <div className="flex items-start gap-2 border-t border-line py-2 pr-3 pl-6">
                      <p className="min-w-0 flex-1 py-1 text-sm leading-[1.45] wrap-anywhere">
                        <span className="mr-1.5 text-xs font-semibold tracking-[0.02em] text-ink-3 uppercase">{t(`kinds.${tip.kind}`)}</span>
                        {tip.text}
                      </p>
                      <button
                        type="button"
                        onClick={() => onDismiss(tip.id)}
                        aria-label={t("dismiss")}
                        className="grid size-8 flex-none cursor-pointer place-items-center rounded-md text-ink-3 transition-[color,background-color,scale] duration-120 hover:bg-sunk hover:text-ink active:scale-[0.94] motion-reduce:active:scale-100"
                      >
                        <IconX size={14} aria-hidden="true" />
                      </button>
                    </div>
                  </PresenceLi>
                ))}
              </Presence>
            </ul>
          )}
          <p className="px-6 pb-4 text-xs text-ink-3">{t("private")}</p>
        </>
      )}
    </section>
  );
}
