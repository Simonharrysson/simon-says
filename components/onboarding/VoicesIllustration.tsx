"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

// Röster (0081): a mini live transcript where each "Talare 2" turns into a name, once, when it
// scrolls into view. Styled like LiveTranscript (speaker in semibold, blue until named). Both
// labels share one grid cell, so the chip keeps the width of the longer one (no layout shift).
// Decorative: aria-hidden, with one visually hidden sentence. Reduced motion: names at once.

const LINES = ["1", "2", "3"] as const;

export function VoicesIllustration({ className }: { className?: string }) {
  const t = useTranslations("onboarding.voices.demo");
  const ref = useRef<HTMLDivElement>(null);
  const [named, setNamed] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || typeof IntersectionObserver === "undefined") {
      setNamed(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNamed(true);
          io.disconnect();
        }
      },
      { threshold: 0.6 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div className={className}>
      <p className="sr-only">{t("label")}</p>
      <div ref={ref} aria-hidden="true" data-named={named || undefined} className="group/voices rounded-lg bg-sunk px-4 py-3 text-sm leading-[1.45]">
        <ul className="flex flex-col gap-1.5">
          {LINES.map((n, i) => (
            <li key={n} className="flex min-w-0 items-baseline text-ink-2">
              <span className="mr-1.5 inline-grid font-semibold">
                <span
                  style={{ transitionDelay: `${150 + i * 140}ms` }}
                  className={cn(
                    "col-start-1 row-start-1 text-blue",
                    "transition-[opacity,translate,filter] duration-(--dur-press) [transition-timing-function:var(--ease-press)]",
                    "group-data-named/voices:-translate-y-1 group-data-named/voices:opacity-0 group-data-named/voices:blur-[2px]",
                    "motion-reduce:transition-none",
                  )}
                >
                  {t("unknown")}
                </span>
                <span
                  style={{ transitionDelay: `${150 + i * 140}ms` }}
                  className={cn(
                    "col-start-1 row-start-1 translate-y-1 text-ink opacity-0 blur-[2px]",
                    "transition-[opacity,translate,filter] duration-(--dur-press) [transition-timing-function:var(--ease-press)]",
                    "group-data-named/voices:translate-y-0 group-data-named/voices:opacity-100 group-data-named/voices:blur-none",
                    "motion-reduce:transition-none",
                  )}
                >
                  {t(`name${n}`)}
                </span>
              </span>
              <span className="truncate">{t(`line${n}`)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
