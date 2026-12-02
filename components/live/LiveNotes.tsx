"use client";

import { useLocale, useTranslations } from "next-intl";
import { DecisionList } from "@/components/home/DecisionList";
import { Presence, PresenceLi } from "@/components/motion/Presence";
import { IconExternal } from "@/components/ui/icons";
import { formatAgo, formatClock } from "@/lib/format";
import type { LiveNotes as LiveNotesData } from "@/lib/meetings/live-notes";
import { isEmptyNotes } from "@/lib/meetings/live-notes";
import type { DocHealth } from "@/lib/ui/live-status";
import { cn } from "@/lib/utils";

/**
 * The running notes on the live page, the surface's main content in every kind of meeting (Privat
 * too): Hittills (the topics so far) → Just nu, then the points, Beslut (facts → decisions, as in the Doc), as the notes engine
 * writes them (re-read on each notes write; "Uppgifter" sits beside it).
 * The same decision list as the meeting page. A meeting with a Google Doc links to it from here;
 * one without ("Ladda upp", 0074) is written only here. The panel keeps its height from the start
 * (no jump when the first notes come), and every state is said: waiting for the first notes,
 * fresh, behind, paused.
 */
export function LiveNotes({
  notes,
  docUrl,
  lastUpdatedAt,
  updatedMinutesAgo,
  health = "ok",
  pausedForening,
  failure,
  untouched,
  bare,
}: {
  /** Undefined: not read yet. */
  notes: LiveNotesData | undefined;
  /** The meeting's Google Doc, or null for a meeting written only in Simon Says. */
  docUrl?: string | null;
  lastUpdatedAt?: string | null;
  updatedMinutesAgo?: number | null;
  health?: DocHealth;
  /** 0070: paused because the förening's Drive account needs renewing (not a new sign-in). */
  pausedForening?: boolean;
  /** Notes writes are failing: why, said plainly (a usage limit by name), with what is still kept. */
  failure?: "usage_limit" | "failing" | null;
  /** "Skriv inte i protokollet": a förening's meeting that writes no Doc; said instead of "Skrivs i Simon Says". */
  untouched?: boolean;
  /** Inside the live surface: no frame of its own. */
  bare?: boolean;
}) {
  const t = useTranslations("live.notes");
  const doc = useTranslations("live.doc");
  const locale = useLocale();
  const empty = !notes || isEmptyNotes(notes);
  const earlier = notes?.earlier ?? [];
  const meta =
    health === "paused"
      ? pausedForening
        ? doc("pausedForening")
        : doc("paused")
      : health === "stale"
        ? lastUpdatedAt
          ? doc("staleAt", { time: formatClock(lastUpdatedAt, locale) })
          : doc("staleNone")
        : lastUpdatedAt
          ? doc("updated", { when: updatedMinutesAgo != null ? formatAgo(updatedMinutesAgo, locale) : doc("at", { time: formatClock(lastUpdatedAt, locale) }) })
          : doc("first");

  return (
    <section aria-labelledby="live-notes-title" className={cn("flex min-h-[16rem] flex-col", !bare && "rounded-lg bg-surface shadow-panel")}>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 px-6 pt-5 pb-4">
        <div className="flex min-w-0 grow basis-[16rem] flex-col gap-0.5">
          <h2 id="live-notes-title" className="text-lg tracking-[-0.02em]">
            {t("title")}
          </h2>
          <p
            className={cn("text-sm text-ink-2", health === "ok" && lastUpdatedAt && !failure && "text-green", health === "paused" && "font-semibold text-red")}
            aria-live="polite"
          >
            {docUrl ? t("whereDoc") : untouched ? t("untouched") : t("where")} · {meta}
          </p>
        </div>
        {docUrl && (
          <a
            className="-my-2 -ml-2 inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md px-2 text-sm font-semibold text-blue no-underline transition-colors duration-120 hover:bg-blue-wash hover:no-underline"
            href={docUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            {t("openDoc")}
            <IconExternal size={16} aria-hidden="true" />
            <span className="sr-only">{doc("newTab")}</span>
          </a>
        )}
      </div>

      {failure && (
        // Calm and specific: what stopped, what is still kept, and that it catches up. A tint, no frame.
        <p role="status" className="mx-6 mb-4 rounded-md bg-sunk px-4 py-3 text-sm text-ink-2 text-pretty">
          {failure === "usage_limit" ? t("failureLimit") : t("failureOther")}
        </p>
      )}
      {empty ? (
        <p className="px-6 pb-6 text-sm text-ink-3">{t("empty")}</p>
      ) : (
        <div className="flex flex-col pb-2">
          {(notes.now || earlier.length > 0) && (
            // "Hittills" → "Just nu": the meeting's path so far, as the notes engine named each topic
            // (its earlier "now" lines), ending where it is now. One tinted block, no frame.
            <div className="mx-6 mb-4 rounded-md bg-blue-wash px-4 py-3">
              {earlier.length > 0 && (
                <>
                  <p id="live-earlier" className="text-xs font-semibold tracking-wide text-ink-2 uppercase">
                    {t("earlier")}
                  </p>
                  <ol aria-labelledby="live-earlier" className="mt-1 mb-3 flex flex-col text-sm text-ink-2">
                    <Presence>
                      {earlier.map((topic) => (
                        <PresenceLi key={topic} className="relative pl-4 wrap-anywhere before:absolute before:top-[0.6em] before:left-0.5 before:size-1.5 before:rounded-full before:bg-[color-mix(in_srgb,var(--blue)_45%,transparent)]">
                          <span className="block py-0.5">{topic}</span>
                        </PresenceLi>
                      ))}
                    </Presence>
                  </ol>
                </>
              )}
              {notes.now && (
                <>
                  <p className="text-xs font-semibold tracking-wide text-blue uppercase">{t("now")}</p>
                  <p className="mt-1 wrap-anywhere" aria-live="polite">
                    {notes.now}
                  </p>
                </>
              )}
            </div>
          )}
          {notes.points.length > 0 && (
            <Block id="live-points" title={t("points")} count={notes.points.length}>
              <ul aria-labelledby="live-points" className="list-dash flex flex-col gap-2">
                <Presence>
                  {notes.points.map((p) => (
                    <PresenceLi key={p.id} className="wrap-anywhere">
                      {p.text}
                    </PresenceLi>
                  ))}
                </Presence>
              </ul>
            </Block>
          )}
          <Block id="live-decisions" title={t("decisions")} emptyText={t("noDecisions")} count={notes.decisions.length}>
            <DecisionList items={notes.decisions.map((d) => ({ itemId: d.id, text: d.text }))} labelledBy="live-decisions" />
          </Block>
          {notes.attendees.length > 0 && (
            <p className="border-t border-line px-6 py-3 text-sm text-ink-2 wrap-anywhere">{t("attended", { names: notes.attendees.join(", ") })}</p>
          )}
        </div>
      )}
    </section>
  );
}

function Block({ id, title, count, emptyText, children }: { id: string; title: string; count: number; emptyText?: string; children: React.ReactNode }) {
  return (
    <div className="border-t border-line px-6 py-4">
      <h3 id={id} className="mb-2 text-sm font-semibold">
        {title}
      </h3>
      {count > 0 ? children : <p className="text-sm text-ink-3">{emptyText}</p>}
    </div>
  );
}
