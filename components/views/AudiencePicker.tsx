"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import { AUDIENCES, type ImportAudience } from "@/lib/history/audience";
import { cn } from "@/lib/utils";

/**
 * "Vem ska se det här?" (0082): one audience for a batch of imported old protocols. A segmented
 * control on a tinted track (no border: it sits inside cards), the active pill slides.
 */
export function AudiencePicker({ value, onChange, disabled = false }: { value: ImportAudience; onChange: (v: ImportAudience) => void; disabled?: boolean }) {
  const t = useTranslations("history.audience");
  const labelId = useId();
  const index = AUDIENCES.indexOf(value);
  const move = (step: number) => onChange(AUDIENCES[(index + step + AUDIENCES.length) % AUDIENCES.length]);
  return (
    <div className="flex flex-col gap-2">
      <span id={labelId} className="text-sm font-medium">
        {t("label")}
      </span>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        data-audience={value}
        className={cn("relative grid w-full max-w-md grid-cols-3 rounded-md bg-sunk p-0.5", disabled && "pointer-events-none opacity-60")}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowDown") move(1);
          else if (e.key === "ArrowLeft" || e.key === "ArrowUp") move(-1);
          else return;
          e.preventDefault();
          const group = e.currentTarget;
          requestAnimationFrame(() => group.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus());
        }}
      >
        <span
          aria-hidden="true"
          className="absolute inset-y-0.5 left-0.5 w-[calc((100%-0.25rem)/3)] rounded-[5px] bg-ink transition-transform duration-200 ease-out motion-reduce:transition-none"
          style={{ transform: `translateX(${index * 100}%)` }}
        />
        {AUDIENCES.map((a) => (
          <button
            key={a}
            type="button"
            role="radio"
            aria-checked={value === a}
            tabIndex={value === a ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(a)}
            className={cn(
              "press relative z-10 min-h-9 rounded-[5px] px-2 py-1.5 text-sm leading-tight font-medium transition-colors duration-200 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus",
              value === a ? "text-on-ink" : "text-ink-2 hover:text-ink",
            )}
          >
            {t(a)}
          </button>
        ))}
      </div>
    </div>
  );
}
