"use client";

import { useEffect, useId, useRef } from "react";
import { useTranslations } from "next-intl";
import { Switch } from "@/components/ui/switch";
import type { ProtocolReason } from "@/lib/meetings/protocol";
import { cn } from "@/lib/utils";

export { humanDocTurnsOn, protocolDefaultOn, type ProtocolReason } from "@/lib/meetings/protocol";

interface ProtocolChoiceProps {
  on: boolean;
  onChange: (on: boolean) => void;
  reason: ProtocolReason;
  disabled?: boolean;
  /**
   * Bumped each time the starter flips the switch: the variant now shown takes the focus (the
   * other one was hidden or removed under it). 0: never moved.
   */
  focusKey?: number;
}

/**
 * "Skriv inte i protokollet" (one meeting): Simon Says creates and writes no Google Doc; the
 * notes, transcript, tasks and summary are in Simon Says for the people the meeting is for.
 * On: a tinted tile in place of the agenda step, saying so (no frame: a box in a box). Off: one
 * row at the foot of the agenda step (`ProtocolSwitchRow`), so the start screen stays one screen.
 * The switch takes effect at once.
 */
export function ProtocolChoice({ on, onChange, reason, disabled, focusKey }: ProtocolChoiceProps) {
  const t = useTranslations("live.protocol");
  const id = useId();
  return (
    <section aria-labelledby={`${id}-label`} className={cn("flex flex-col gap-1.5 rounded-lg bg-sunk/60 p-4", focusKey ? "motion-safe:animate-panel-in" : undefined)}>
      <SwitchLine id={id} on={on} onChange={onChange} disabled={disabled} focusKey={focusKey} />
      <div id={`${id}-hint`} className="flex flex-col gap-1 text-sm text-ink-2 text-pretty">
        <p className="font-medium text-ink">{t("on")}</p>
        <p>{t("onText")}</p>
        {reason?.kind === "human-doc" && <p className="text-ink-3 wrap-anywhere">{t("humanDoc", { name: reason.name })}</p>}
        {reason?.kind === "member" && <p className="text-ink-3">{t("member")}</p>}
      </div>
    </section>
  );
}

/** The switch while it is off: one row (the agenda step above says where the Doc goes). */
export function ProtocolSwitchRow({ on, onChange, disabled, focusKey }: Omit<ProtocolChoiceProps, "reason">) {
  const t = useTranslations("live.protocol");
  const id = useId();
  return (
    <div className="text-sm">
      <SwitchLine id={id} on={on} onChange={onChange} disabled={disabled} focusKey={focusKey} />
      <p id={`${id}-hint`} className="sr-only">
        {t("off")}
      </p>
    </div>
  );
}

function SwitchLine({ id, on, onChange, disabled, focusKey = 0 }: { id: string; on: boolean; onChange: (on: boolean) => void; disabled?: boolean; focusKey?: number }) {
  const t = useTranslations("live.protocol");
  const ref = useRef<HTMLButtonElement>(null);
  // A hidden variant (display: none) can't take focus, so only the one on screen does.
  useEffect(() => {
    if (focusKey > 0) ref.current?.focus();
  }, [focusKey]);
  return (
    <div className="grid grid-cols-[1fr_auto] items-center gap-x-4">
      <label id={`${id}-label`} htmlFor={`${id}-switch`} className="cursor-pointer font-medium">
        {t("label")}
      </label>
      <Switch
        id={`${id}-switch`}
        checked={on}
        onCheckedChange={(v) => onChange(v === true)}
        disabled={disabled}
        aria-describedby={`${id}-hint`}
        ref={ref}
      />
    </div>
  );
}
