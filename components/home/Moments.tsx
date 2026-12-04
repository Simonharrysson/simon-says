"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Dialog as DialogPrimitive } from "radix-ui";
import { transcriptAtAction, transcriptMomentAction } from "@/app/(app)/orgs/moment-actions";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { MomentLine } from "@/lib/meetings/moments";
import { formatSaidAt } from "@/lib/notes/sources";
import { cn } from "@/lib/utils";

// "Visa var det sades" on a decision or task (0069) and the transcript sheet it opens: the lines around the
// moment, the source line(s) on a tint, scrolled into view. A side sheet from the right on wide
// screens, a bottom sheet on a phone. Text only (the saved audio is for the Simon Says team only, 0079). The lines are read on click
// (the server re-checks who may read them) and kept for the visit, so a second open is instant.

type Load = { state: "loading" } | { state: "error" } | { state: "ok"; lines: MomentLine[] };

interface Open {
  itemId: string;
  saidAtMs: number;
}

const Ctx = createContext<((m: Open, from: HTMLElement) => void) | null>(null);


export function MomentsProvider({ meetingId, children }: { meetingId: string; children: ReactNode }) {
  const [open, setOpen] = useState<Open | null>(null);
  const [shown, setShown] = useState(false);
  const cache = useRef(new Map<string, Load>());
  // The link that opened the sheet: focus goes back to it on close (there is no Dialog.Trigger).
  const from = useRef<HTMLElement | null>(null);
  const [, rerender] = useState(0);

  const fetchLines = useCallback(
    (itemId: string) => {
      cache.current.set(itemId, { state: "loading" });
      rerender((n) => n + 1);
      // "at:<ms>": a search hit on a transcript line (0101); otherwise a decision's or task's id.
      (itemId.startsWith("at:") ? transcriptAtAction(meetingId, Number(itemId.slice(3))) : transcriptMomentAction(meetingId, itemId))
        .then((r) => cache.current.set(itemId, r.ok ? { state: "ok", lines: r.lines } : { state: "error" }))
        .catch(() => cache.current.set(itemId, { state: "error" }))
        .finally(() => rerender((n) => n + 1));
    },
    [meetingId],
  );

  const show = useCallback(
    (m: Open, el: HTMLElement) => {
      from.current = el;
      setOpen(m);
      setShown(true);
      const have = cache.current.get(m.itemId);
      if (!have || have.state === "error") fetchLines(m.itemId);
    },
    [fetchLines],
  );

  // A search hit's link (`?moment=<item id>`, lib/search/query.ts hitHref) opens that line's sheet
  // once, as a click on its own link would (the server still decides what it may show). The
  // parameter is dropped at once, so a reload or a second provider on the page doesn't reopen it.
  useEffect(() => {
    const url = new URL(window.location.href);
    const id = url.searchParams.get("moment");
    const at = url.searchParams.get("at");
    const drop = (key: string) => {
      url.searchParams.delete(key);
      window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    };
    // `?at=<ms>`: a transcript line a search found; the sheet opens there (focus returns to the page heading).
    if (at && /^\d{1,10}$/.test(at)) {
      drop("at");
      const heading = document.querySelector<HTMLElement>("h1") ?? document.body;
      show({ itemId: `at:${Number(at)}`, saidAtMs: Number(at) }, heading);
      return;
    }
    if (!id) return;
    const el = document.querySelector<HTMLElement>(`[data-moment="${CSS.escape(id)}"]`);
    if (!el) return;
    drop("moment");
    el.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    el.click();
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const load = open ? (cache.current.get(open.itemId) ?? { state: "loading" as const }) : null;
  return (
    <Ctx.Provider value={show}>
      {children}
      <DialogPrimitive.Root open={shown} onOpenChange={setShown}>
        <TranscriptSheet
          open={open}
          shown={shown}
          load={load}
          onRetry={() => open && fetchLines(open.itemId)}
          onCloseFocus={(e) => {
            if (!from.current?.isConnected) return;
            e.preventDefault();
            from.current.focus();
          }}
        />
      </DialogPrimitive.Root>
    </Ctx.Provider>
  );
}

/**
 * How a line's quiet action shows (the line is `group/line`): with a mouse only on the line's hover
 * or keyboard focus (like "Lägg till"); on touch always. Opacity only: its place is kept, nothing shifts.
 */
export const REVEAL_WITH_LINE =
  "pointer-fine:opacity-0 pointer-fine:group-hover/line:opacity-100 pointer-fine:group-focus-within/line:opacity-100";

/**
 * "Visa var det sades": the line's own quiet action that opens the transcript at the moment. No
 * time on screen (Simon: time figures are rarely needed); the accessible name keeps it ("Visa var
 * det sades i transkriptionen, 41:52"). `reveal`: with a mouse it shows with its line (hover or
 * keyboard focus, `group/line`), like an action; on touch it is always there. Renders
 * nothing outside a MomentsProvider.
 */
export function MomentLink({ itemId, saidAtMs, className, reveal = false }: { itemId: string; saidAtMs: number; className?: string; reveal?: boolean }) {
  const t = useTranslations("home");
  const show = useContext(Ctx);
  if (!show) return null;
  const time = formatSaidAt(saidAtMs);
  return (
    <button
      type="button"
      data-moment={itemId}
      onClick={(e) => show({ itemId, saidAtMs }, e.currentTarget)}
      aria-label={t("meeting.momentLink", { time })}
      aria-haspopup="dialog"
      className={cn(
        "inline-flex h-6 flex-none items-center rounded-sm px-1.5 align-baseline text-sm font-normal whitespace-nowrap text-ink-3",
        "transition-[background-color,color,opacity,scale] duration-150 ease-out hover:bg-sunk hover:text-ink active:scale-[0.96] motion-reduce:transition-none",
        "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink",
        reveal && REVEAL_WITH_LINE,
        className,
      )}
    >
      {t("meeting.momentShow")}
    </button>
  );
}

function TranscriptSheet({
  open,
  shown,
  load,
  onRetry,
  onCloseFocus,
}: {
  open: Open | null;
  shown: boolean;
  load: Load | null;
  onRetry: () => void;
  onCloseFocus: (e: Event) => void;
}) {
  const t = useTranslations("home");
  const list = useRef<HTMLOListElement>(null);
  const lines = load?.state === "ok" ? load.lines : null;

  // The source line in the middle of the view once the lines are there, on every open (instant: no scroll animation).
  const itemId = open?.itemId;
  useEffect(() => {
    if (!lines || !shown) return;
    const frame = requestAnimationFrame(() => list.current?.querySelector<HTMLElement>("[data-source]")?.scrollIntoView({ block: "center" }));
    return () => cancelAnimationFrame(frame);
  }, [lines, shown, itemId]);

  const time = open ? formatSaidAt(open.saidAtMs) : "";
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
      <DialogPrimitive.Content
        data-testid="transcript-sheet"
        onCloseAutoFocus={onCloseFocus}
        className={cn(
          "fixed z-50 flex flex-col bg-surface text-ink shadow-lift outline-none",
          // Phone: a bottom sheet. Wide: a side sheet from the right.
          "inset-x-0 bottom-0 max-h-[85dvh] rounded-t-xl",
          "sm:inset-x-auto sm:top-0 sm:right-0 sm:bottom-0 sm:max-h-none sm:w-[min(28rem,100vw)] sm:rounded-none sm:rounded-l-xl",
          "duration-300 ease-[var(--ease-spring)] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:duration-200 data-[state=closed]:ease-out",
          "max-sm:data-[state=open]:slide-in-from-bottom max-sm:data-[state=closed]:slide-out-to-bottom sm:data-[state=open]:slide-in-from-right sm:data-[state=closed]:slide-out-to-right",
        )}
      >
        <div aria-hidden="true" className="mx-auto mt-2 h-1 w-10 flex-none rounded-full bg-line sm:hidden" />
        <div className="flex flex-none flex-col gap-1 px-6 pt-4 pb-3 max-[30rem]:px-4">
          <DialogPrimitive.Title className="text-lg font-semibold tabular-nums">{t("meeting.momentTitle", { time })}</DialogPrimitive.Title>
          <DialogPrimitive.Description className="text-sm text-ink-2">{t("meeting.momentNoAudio")}</DialogPrimitive.Description>
        </div>
        <div
          // Focusable, so the transcript scrolls from the keyboard too.
          tabIndex={0}
          role="region"
          aria-label={t("meeting.momentTitle", { time })}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-md px-3 pb-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink max-[30rem]:px-1"
          aria-live="polite"
          aria-busy={load?.state === "loading"}
        >
          {load?.state === "error" ? (
            <div className="flex flex-col items-start gap-3 px-3 py-2">
              <p className="text-sm text-ink-2">{t("meeting.momentError")}</p>
              <Button size="sm" onClick={onRetry}>
                {t("meeting.momentRetry")}
              </Button>
            </div>
          ) : lines ? (
            <ol ref={list} className="flex flex-col gap-1">
              {lines.map((l, i) => (
                <li
                  key={i}
                  {...(l.source ? { "data-source": "", "aria-current": "true" as const } : {})}
                  className={cn("flex flex-col gap-0.5 rounded-md px-3 py-2 animate-in fade-in-0 duration-200", l.source ? "bg-amber-wash" : "text-ink-2")}
                >
                  <span className="flex items-baseline gap-2 text-sm">
                    <span className="tabular-nums text-ink-3">{formatSaidAt(l.atMs)}</span>
                    <span className={cn("font-medium", l.source ? "text-ink" : "text-ink-2")}>{l.speaker ?? t("meeting.momentUnknownSpeaker")}</span>
                    {l.source && <span className="sr-only">{t("meeting.momentSourceLine")}</span>}
                  </span>
                  <span className={cn("wrap-anywhere", l.source && "text-ink")}>{l.text}</span>
                </li>
              ))}
            </ol>
          ) : (
            <div role="status" className="flex flex-col gap-3 px-3 py-2" aria-label={t("meeting.momentLoading")}>
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="flex flex-col gap-1.5">
                  <Skeleton className="h-3.5 w-24" />
                  <Skeleton className={cn("h-4", i % 2 ? "w-2/3" : "w-full")} />
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="flex flex-none justify-end bg-board px-6 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] max-[30rem]:px-4 sm:rounded-bl-xl">
          <DialogPrimitive.Close asChild>
            <Button>{t("meeting.momentClose")}</Button>
          </DialogPrimitive.Close>
        </div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
