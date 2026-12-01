"use client";

import { Dialog as DialogPrimitive } from "radix-ui";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Presence, PresenceLi } from "@/components/motion/Presence";
import { Button } from "@/components/ui/button";
import { IconArrowDown, IconMic, IconMicOff, IconPause } from "@/components/ui/icons";
import { tailText } from "@/lib/format";
import type { PartialMode } from "@/lib/ui/live-status";
import { stripLines } from "@/lib/live/strip";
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
  /** The line was re-heard after drifting into another language ("rättad"). */
  corrected?: boolean;
}

/** Within this many px of the bottom counts as "at the bottom" (the view follows new lines). */
const STICK_PX = 32;

/**
 * Who said what, live, kept small: the notes are the page. A slim strip pinned to the bottom of
 * the live surface shows the last one or two lines (speaker + newest words, the older one fading),
 * with the mic ring that follows the input level, so a dead mic shows. Fixed height from the first
 * second (CLS 0). "Hela texten" opens the whole transcript: a side sheet on wide screens, a bottom
 * sheet on a phone, following new lines unless the reader scrolled up. Voices are named from the
 * sheet (it closes and the speaker list takes over) or straight in the speaker list.
 */
export function LiveTranscript({
  turns,
  partial,
  mode = "live",
  level,
  onNameSpeaker,
  defaultOpen = false,
}: {
  turns: ShownTurn[];
  partial: string;
  mode?: PartialMode;
  /** Mic level 0–1. */
  level?: number | null;
  /** A turn's unnamed label was pressed: name that voice (in the speaker list). */
  onNameSpeaker?: (speakerKey: string) => void;
  /** /design: the sheet open. */
  defaultOpen?: boolean;
}) {
  const t = useTranslations("live.partial");
  const tt = useTranslations("live.transcript");
  const [open, setOpen] = useState(defaultOpen);
  /** A voice was pressed in the sheet: focus goes to the speaker list, not back to the button. */
  const naming = useRef(false);

  const ring = Math.max(0, Math.min(1, (level ?? 0) * 4));
  const icon = mode === "paused" ? <IconPause size={18} /> : mode === "silent" ? <IconMicOff size={18} /> : <IconMic size={18} />;
  const status = mode === "paused" ? t("paused") : mode === "silent" ? t("silent") : null;
  const lines = stripLines(turns, status ? "" : partial);

  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <section
        // Pinned to the bottom of the screen while the notes scroll; the surface's last row otherwise.
        className="sticky bottom-0 z-10 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4 rounded-b-lg border-t border-line bg-board px-6 py-3 max-[30rem]:gap-3 max-[30rem]:px-4"
        data-mode={mode}
        data-strip=""
        aria-label={tt("label")}
      >
        <span
          className={cn("relative grid size-9 place-items-center rounded-full bg-surface", mode === "live" ? "text-red" : "text-ink-3")}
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
        {/* Two lines tall whatever is said. Screen readers get the sheet's log, not every word here. */}
        <div className="flex h-[2.9em] min-w-0 flex-col justify-end overflow-hidden text-sm leading-[1.45]" data-testid="transcript-strip">
          <span className="sr-only">{tt("now")}</span>
          {status || lines.length === 0 ? (
            <p className="truncate text-ink-3">{status ?? t("listening")}</p>
          ) : (
            <ul aria-hidden="true">
              {lines.map((l, i) => (
                <li
                  key={l.key}
                  className={cn(
                    "truncate transition-colors duration-300 ease-out motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 motion-safe:duration-200",
                    // The older line fades back: the eye goes to the newest.
                    i < lines.length - 1 ? "text-ink-3" : "text-ink-2",
                    l.partial && "text-ink-3",
                  )}
                >
                  {l.who && <span className={cn("mr-1.5 font-semibold", i < lines.length - 1 ? "" : l.named ? "text-ink" : "text-blue")}>{l.who}</span>}
                  {l.text}
                  {l.partial && mode === "live" && <span className="ml-0.5 inline-block h-[1em] w-[2px] translate-y-[2px] animate-pulse bg-ink-3 motion-reduce:animate-none" />}
                </li>
              ))}
            </ul>
          )}
        </div>
        <DialogPrimitive.Trigger asChild>
          <button
            type="button"
            className="-my-1 inline-flex min-h-9 flex-none cursor-pointer items-center rounded-md px-2 text-sm font-semibold text-ink-3 transition-[color,background-color,scale] duration-120 hover:bg-surface hover:text-ink active:scale-[0.97] motion-reduce:active:scale-100"
          >
            {tt("open")}
          </button>
        </DialogPrimitive.Trigger>
      </section>
      <TranscriptSheet
        turns={turns}
        partial={partial}
        status={status}
        mode={mode}
        open={open}
        onCloseFocus={(e) => {
          if (naming.current) e.preventDefault();
          naming.current = false;
        }}
        onNameSpeaker={
          onNameSpeaker &&
          ((key) => {
            naming.current = true;
            setOpen(false);
            // After the sheet lets go of focus: the speaker list focuses its name field.
            requestAnimationFrame(() => onNameSpeaker(key));
          })
        }
      />
    </DialogPrimitive.Root>
  );
}

function TranscriptSheet({
  turns,
  partial,
  status,
  mode,
  open,
  onCloseFocus,
  onNameSpeaker,
}: {
  turns: ShownTurn[];
  partial: string;
  status: string | null;
  mode: PartialMode;
  open: boolean;
  onCloseFocus: (e: Event) => void;
  onNameSpeaker?: (speakerKey: string) => void;
}) {
  const tt = useTranslations("live.transcript");
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);
  const [away, setAway] = useState(false);
  const line = partial.trim();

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
  // Opened: start at the newest line.
  useEffect(() => {
    if (!open) return;
    stuck.current = true;
    setAway(false);
    const id = requestAnimationFrame(toBottom);
    return () => cancelAnimationFrame(id);
  }, [open, toBottom]);
  // New lines and a growing partial: follow them while the reader is at the bottom.
  useLayoutEffect(() => {
    if (stuck.current) toBottom();
  }, [turns, partial, toBottom]);
  // A turn opening (its height animates) keeps growing after layout: follow that too.
  useEffect(() => {
    const el = content.current;
    if (!open || !el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stuck.current) toBottom();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, toBottom]);

  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/30 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
      <DialogPrimitive.Content
        data-testid="transcript-sheet"
        onCloseAutoFocus={onCloseFocus}
        // The sheet itself takes focus (Esc, Tab into the lines), not the scroll area's focus ring.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement | null)?.focus();
        }}
        className={cn(
          "fixed z-50 flex flex-col bg-surface text-ink shadow-lift outline-none",
          // Phone: a bottom sheet. Wide: a side sheet from the right.
          "inset-x-0 bottom-0 h-[80dvh] rounded-t-xl",
          "sm:inset-x-auto sm:top-0 sm:right-0 sm:bottom-0 sm:h-auto sm:w-[min(28rem,100vw)] sm:rounded-none sm:rounded-l-xl",
          "duration-300 ease-[var(--ease-spring)] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:duration-200 data-[state=closed]:ease-out",
          "max-sm:data-[state=open]:slide-in-from-bottom max-sm:data-[state=closed]:slide-out-to-bottom sm:data-[state=open]:slide-in-from-right sm:data-[state=closed]:slide-out-to-right",
          "motion-reduce:animate-none motion-reduce:data-[state=closed]:animate-none",
        )}
      >
        <div aria-hidden="true" className="mx-auto mt-2 h-1 w-10 flex-none rounded-full bg-line sm:hidden" />
        <div className="flex flex-none flex-col gap-1 px-6 pt-4 pb-3 max-[30rem]:px-4">
          <DialogPrimitive.Title className="text-lg font-semibold">{tt("title")}</DialogPrimitive.Title>
          <DialogPrimitive.Description className="text-sm text-ink-2">{tt("sheetHint")}</DialogPrimitive.Description>
        </div>
        <div className="relative min-h-0 flex-1">
          <div
            ref={scroller}
            onScroll={onScroll}
            onWheel={touched}
            onTouchMove={touched}
            onPointerDown={touched}
            onKeyDown={touched}
            tabIndex={0}
            className="h-full overflow-y-auto overscroll-contain px-6 pb-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink max-[30rem]:px-4"
          >
            <div ref={content} className="flex min-h-full flex-col justify-end text-sm leading-[1.5]">
              <div role="log" aria-label={tt("turns")}>
                {turns.length === 0 && !line ? (
                  <p className="text-ink-3">{status ?? tt("nothing")}</p>
                ) : (
                  <ul className="flex flex-col divide-y divide-line">
                    <Presence>
                      {turns.map((turn) => (
                        <PresenceLi key={turn.key} className="flex flex-col gap-0.5 py-2.5 text-ink-2 wrap-anywhere">
                          <span className="flex items-baseline gap-2">
                            {turn.named || !turn.nameable || !onNameSpeaker ? (
                              <span className={cn("font-semibold", turn.named ? "text-ink" : "text-blue")}>{turn.who}</span>
                            ) : (
                              <button
                                type="button"
                                className="-mx-1 cursor-pointer rounded-sm px-1 font-semibold text-blue underline decoration-dotted decoration-1 underline-offset-[3px] transition-colors duration-120 hover:bg-blue-wash"
                                onClick={() => onNameSpeaker(turn.speakerKey)}
                                aria-label={tt("nameThis", { label: turn.who })}
                              >
                                {turn.who}
                              </button>
                            )}
                            {turn.corrected && (
                              <span className="text-xs text-ink-3" title={tt("correctedHint")}>
                                {tt("corrected")}
                                <span className="sr-only">: {tt("correctedHint")}</span>
                              </span>
                            )}
                          </span>
                          <span>{turn.text}</span>
                        </PresenceLi>
                      ))}
                    </Presence>
                  </ul>
                )}
              </div>
              {/* The half-heard line: display only, so screen readers get the turns, not every word. */}
              {(line || status) && (turns.length > 0 || line) && (
                <p className={cn("border-t border-line pt-2.5 text-ink-3", mode === "last-heard" && "italic")} aria-hidden="true">
                  {status ?? tailText(line, 400)}
                  {!status && line && mode === "live" && <span className="ml-0.5 inline-block h-[1em] w-[2px] translate-y-[2px] animate-pulse bg-ink-3 motion-reduce:animate-none" />}
                </p>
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
              className="absolute right-6 bottom-3 inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-full bg-surface px-3 text-xs font-semibold text-ink-2 shadow-panel transition-[scale,background-color] duration-120 hover:text-ink active:scale-[0.97] motion-reduce:active:scale-100"
            >
              <IconArrowDown size={14} aria-hidden="true" />
              {tt("toLatest")}
            </button>
          )}
        </div>
        <div className="flex flex-none justify-end bg-board px-6 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] max-[30rem]:px-4 sm:rounded-bl-xl">
          <DialogPrimitive.Close asChild>
            <Button>{tt("close")}</Button>
          </DialogPrimitive.Close>
        </div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
