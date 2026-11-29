"use client";

import { useEffect, useState, type ReactNode } from "react";
import { IconCalendar } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

// Kom igång's two small moments (Kalender and Mötesdokument): something got connected or chosen,
// and the page says so with a check that draws itself. Motion is CSS only (app/globals.css,
// `connect-*`): transform, opacity, clip-path and a stroke, so nothing around it moves (CLS 0), and
// a press is never held up. Under reduced motion the end state shows at once: the moving parts are
// not rendered, the rest has its animation off. Screen readers get the line once, after mount
// (a live region filled at load is often not read).

/** The green round check. `draw`: the tick draws itself (after `delay`), else it is just there. */
export function DrawnCheck({ size = "md", draw = false, className }: { size?: "sm" | "md"; draw?: boolean; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid flex-none place-items-center rounded-full bg-green text-on-ink",
        size === "md" ? "size-(--morph-h)" : "size-6",
        draw && (size === "md" ? "animate-connect-show" : "animate-tile-check"),
        "motion-reduce:animate-none",
        className,
      )}
    >
      <svg viewBox="0 0 24 24" width={size === "md" ? 20 : 14} height={size === "md" ? 20 : 14} fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" focusable="false">
        <path d="M5 12.5l4.5 4.5L19 7.5" strokeDasharray={24} className={cn(draw && (size === "md" ? "animate-connect-draw" : "animate-tile-draw"), "motion-reduce:animate-none")} />
      </svg>
    </span>
  );
}

/** A polite live region that says `text` once, shortly after mount or when it changes (never at load). */
export function Announce({ text }: { text: string | null }) {
  const [said, setSaid] = useState("");
  useEffect(() => {
    if (!text) return;
    const timer = setTimeout(() => setSaid(text), 350);
    return () => clearTimeout(timer);
  }, [text]);
  return (
    <span className="sr-only" aria-live="polite" aria-atomic="true">
      {said}
    </span>
  );
}

export type ConnectState = "idle" | "celebrate" | "calm";

/**
 * The calendar's connect moment, in one fixed-height row (the height of the button, or two lines
 * of text on a phone, whichever is taller: nothing below moves when it changes).
 * - idle: the primary connect button (`button`, a form posting to Google's consent).
 * - celebrate: back from Google, connected. The button's look shrinks into a green circle, the
 *   check draws itself and `line` rises in beside it; announced once.
 * - calm: connected before; the check and `line`, still.
 */
export function ConnectMoment({ state, button, label, line }: { state: ConnectState; button: ReactNode; label: string; line: ReactNode }) {
  const celebrate = state === "celebrate";
  return (
    <div data-connect-moment className="grid min-h-[max(var(--morph-h),2lh)] items-center text-sm [--morph-h:2.5rem] [grid-template-areas:'stack'] max-md:[--morph-h:2.75rem]">
      {state === "idle" ? (
        <div className="[grid-area:stack]">{button}</div>
      ) : (
        <>
          {celebrate && (
            // The button as it was pressed, morphing (never under reduced motion: the end shows).
            <span
              aria-hidden="true"
              data-morph
              className="pointer-events-none inline-flex h-(--morph-h) items-center gap-2 justify-self-start rounded-md border border-transparent bg-green px-3 leading-none font-medium whitespace-nowrap text-on-ink animate-connect-morph [grid-area:stack] motion-reduce:hidden"
            >
              <span className="inline-flex items-center gap-2 animate-connect-label">
                <IconCalendar size={18} />
                {label}
              </span>
            </span>
          )}
          <span className="flex items-center gap-3 [grid-area:stack]">
            <DrawnCheck draw={celebrate} />
            <span data-connect-line className={cn("max-w-[30rem] text-ink", celebrate && "animate-connect-line motion-reduce:animate-none")}>
              {line}
            </span>
          </span>
        </>
      )}
    </div>
  );
}
