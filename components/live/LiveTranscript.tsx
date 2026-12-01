"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Presence, PresenceLi } from "@/components/motion/Presence";
import { IconArrowDown, IconMic, IconMicOff, IconPause } from "@/components/ui/icons";
import { tailText } from "@/lib/format";
import type { PartialMode } from "@/lib/ui/live-status";
import { cn } from "@/lib/utils";

/** One turn as shown: who (a name once confirmed, else "Talare 2") and what they said. */
export interface ShownTurn {
  key: string;
  /** `${elSessionId}::${speakerLabel}`: the voice, for "name this voice". */
  speakerKey: string;
  who: string;
  /** The voice has a confirmed name (else the label, in blue). */
  named: boolean;
  /** The voice is in the speaker list, so it can be named from here. */
  nameable: boolean;
  text: string;
}

/** Within this many px of the bottom counts as "at the bottom" (the view follows new lines). */
const STICK_PX = 32;

/** "Visa text" remembered in this browser (the person running meetings on this laptop). */
const SHOW_TEXT_KEY = "simon-says.live.showText";

function readShowText(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(SHOW_TEXT_KEY) === "1";
  } catch {
    return false;
  }
}

function writeShowText(on: boolean): void {
  try {
    window.localStorage.setItem(SHOW_TEXT_KEY, on ? "1" : "0");
  } catch {
    // Private mode or blocked storage: the choice just isn't remembered.
  }
}

/**
 * Who said what, live: the last turns with their speaker, the half-heard line growing at the
 * bottom (display only, never stored), older turns fading up and out of a fixed-height window
 * (no layout shift). Read-only; it follows new lines unless the reader scrolled up, and then
 * offers "Till senaste". The mic ring on the left follows the input level, still when the mic
 * hears nothing, so a dead mic shows.
 *
 * The text is hidden by default (it pulled the eye from the notes in a real meeting): a slim row
 * with the mic ring, the status and a quiet "Visa text", remembered in this browser. Voices are
 * named in the speaker list either way (it shows what each unnamed voice said).
 */
export function LiveTranscript({
  turns,
  partial,
  mode = "live",
  level,
  onNameSpeaker,
}: {
  turns: ShownTurn[];
  partial: string;
  mode?: PartialMode;
  /** Mic level 0–1. */
  level?: number | null;
  /** A turn's unnamed label was pressed: name that voice (in the speaker list). */
  onNameSpeaker?: (speakerKey: string) => void;
}) {
  const t = useTranslations("live.partial");
  const tt = useTranslations("live.transcript");
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const [away, setAway] = useState(false);
  // The saved choice, applied before the first paint (no shift) and never during server rendering
  // (no hydration mismatch where a live surface is server-rendered, as in /design).
  const [showText, setShowText] = useState(false);
  useLayoutEffect(() => {
    if (readShowText()) setShowText(true);
  }, []);
  const textId = useId();
  const toggleText = () =>
    setShowText((on) => {
      writeShowText(!on);
      if (!on) stuck.current = true;
      return !on;
    });

  const toBottom = useCallback(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);
  /** When the reader last scrolled by hand: only they can unstick the view, never a layout change. */
  const touchedAt = useRef(0);
  const touched = () => {
    touchedAt.current = Date.now();
  };
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX;
    if (atBottom) {
      stuck.current = true;
      setAway(false);
    } else if (Date.now() - touchedAt.current < 1000) {
      stuck.current = false;
      setAway(true);
    }
  };
  // New lines and a growing partial: follow them while the reader is at the bottom.
  useLayoutEffect(() => {
    if (stuck.current) toBottom();
  }, [turns, partial, toBottom, showText]);
  // After fonts and the rows' first layout settle (the window is anchored to the newest line).
  useEffect(() => {
    const id = requestAnimationFrame(() => stuck.current && toBottom());
    return () => cancelAnimationFrame(id);
  }, [toBottom, showText]);
  // A turn opening (its height animates) keeps growing after layout: follow that too.
  useEffect(() => {
    const el = content.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stuck.current) toBottom();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [toBottom, showText]);

  const ring = Math.max(0, Math.min(1, (level ?? 0) * 4));
  const icon = mode === "paused" ? <IconPause size={18} /> : mode === "silent" ? <IconMicOff size={18} /> : <IconMic size={18} />;
  const status = mode === "paused" ? t("paused") : mode === "silent" ? t("silent") : null;
  const line = partial.trim();
  const nothing = turns.length === 0 && !line;

  const toggle = (
    <button
      type="button"
      onClick={toggleText}
      aria-expanded={showText}
      aria-controls={showText ? textId : undefined}
      className="-my-1 inline-flex min-h-9 flex-none cursor-pointer items-center rounded-md px-2 text-sm font-semibold text-ink-3 transition-[color,background-color,scale] duration-120 hover:bg-surface hover:text-ink active:scale-[0.97] motion-reduce:active:scale-100"
    >
      {showText ? tt("hide") : tt("show")}
    </button>
  );

  return (
    <section className="relative grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-4 border-t border-line bg-board px-6 py-3 max-[30rem]:gap-3 max-[30rem]:px-4" data-mode={mode} data-text={showText ? "shown" : "hidden"} aria-label={tt("label")}>
      <span
        className={cn("relative mt-1 grid size-9 place-items-center rounded-full bg-surface", mode === "live" ? "text-red" : "text-ink-3")}
        aria-hidden="true"
      >
        {icon}
        {mode === "live" && (
          // The listening ring follows the mic level (--level 0–1). Reduced motion: opacity only.
          <span
            className="absolute -inset-1 [scale:calc(1+0.3*var(--level))] rounded-[inherit] border-2 border-[color-mix(in_srgb,var(--red)_45%,transparent)] opacity-[calc(0.15+0.85*var(--level))] transition-[scale,opacity] duration-160 ease-out motion-reduce:[scale:none] motion-reduce:transition-opacity motion-reduce:duration-400 motion-reduce:ease-linear"
            style={{ ["--level" as string]: ring.toFixed(2) }}
          />
        )}
      </span>
      {!showText ? (
        // Text hidden: one calm line, the same height whatever is said.
        <p className="mt-1 flex min-h-9 min-w-0 items-center text-sm text-ink-3">
          <span className="truncate">{status ?? t("listening")}</span>
        </p>
      ) : (
      <div className="relative min-w-0 motion-safe:animate-panel-in" id={textId}>
        <div
          ref={scroller}
          onScroll={onScroll}
          onWheel={touched}
          onTouchMove={touched}
          onPointerDown={touched}
          onKeyDown={touched}
          // Fixed height from the first second (CLS 0). The top fades, so older turns leave softly.
          className="h-[8.25rem] overflow-y-auto overscroll-contain [mask-image:linear-gradient(to_bottom,transparent,black_1.75rem)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          tabIndex={0}
        >
          <div ref={content} className="flex min-h-full flex-col justify-end pt-6 text-sm leading-[1.45]">
            {nothing ? (
              <p className="pb-1 text-ink-3">{status ?? t("listening")}</p>
            ) : (
              <>
                <div role="log" aria-label={tt("turns")}>
                <ul className="flex flex-col gap-1.5">
                  <Presence>
                    {turns.map((turn) => (
                      <PresenceLi key={turn.key} className="text-ink-2 wrap-anywhere">
                        {turn.named || !turn.nameable || !onNameSpeaker ? (
                          <span className={cn("mr-1.5 font-semibold", turn.named ? "text-ink" : "text-blue")}>{turn.who}</span>
                        ) : (
                          <button
                            type="button"
                            className="-mx-1 mr-0.5 cursor-pointer rounded-sm px-1 font-semibold text-blue underline decoration-dotted decoration-1 underline-offset-[3px] transition-colors duration-120 hover:bg-blue-wash"
                            onClick={() => onNameSpeaker(turn.speakerKey)}
                            aria-label={tt("nameThis", { label: turn.who })}
                          >
                            {turn.who}
                          </button>
                        )}
                        {turn.text}
                      </PresenceLi>
                    ))}
                  </Presence>
                </ul>
                </div>
                {/* The half-heard line: display only, so screen readers get the turns, not every word. */}
                <p className={cn("min-h-[1.45em] pt-1.5 text-ink-3", mode === "last-heard" && "italic")} aria-hidden="true">
                  {status ?? (line ? tailText(line, 160) : "")}
                  {!status && line && mode === "live" && <span className="ml-0.5 inline-block h-[1em] w-[2px] translate-y-[2px] animate-pulse bg-ink-3 motion-reduce:animate-none" />}
                </p>
              </>
            )}
          </div>
        </div>
        {away && (
          <button
            type="button"
            onClick={() => {
              stuck.current = true;
              setAway(false);
              toBottom();
            }}
            className="absolute right-0 bottom-1 inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-full bg-surface px-3 text-xs font-semibold text-ink-2 shadow-panel transition-[scale,background-color] duration-120 hover:text-ink active:scale-[0.97] motion-reduce:active:scale-100"
          >
            <IconArrowDown size={14} aria-hidden="true" />
            {tt("toLatest")}
          </button>
        )}
      </div>
      )}
      <div className="mt-1 flex min-h-9 items-center">{toggle}</div>
    </section>
  );
}
