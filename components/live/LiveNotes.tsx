"use client";

import { useLocale, useTranslations } from "next-intl";
import { DecisionList } from "@/components/home/DecisionList";
import { Presence, PresenceLi } from "@/components/motion/Presence";
import { formatAgo, formatClock } from "@/lib/format";
import type { LiveNotes as LiveNotesData } from "@/lib/meetings/live-notes";
import { isEmptyNotes } from "@/lib/meetings/live-notes";
import type { DocHealth } from "@/lib/ui/live-status";
import { cn } from "@/lib/utils";

/**
 * The running notes of a meeting without a Google Doc ("Ladda upp", 0072), in the Doc card's
 * place on the live page: Just nu, Beslut and the other points, as the notes engine writes them
 * (polled with the tasks; "Uppgifter" stays in its own panel beside it). The same decision list as
 * the meeting page. The panel keeps its height from the start (no jump when the first notes come),
 * and every state is said: waiting for the first notes, fresh, behind.
 */
export function LiveNotes({
  title,
  notes,
  lastUpdatedAt,
  updatedMinutesAgo,
  health = "ok",
}: {
  title: string;
  /** Undefined: not read yet. */
  notes: LiveNotesData | undefined;
  lastUpdatedAt?: string | null;
  updatedMinutesAgo?: number | null;
  health?: DocHealth;
}) {
  const t = useTranslations("live.notes");
  const doc = useTranslations("live.doc");
  const locale = useLocale();
  const empty = !notes || isEmptyNotes(notes);
  const meta =
    health === "stale"
      ? lastUpdatedAt
        ? doc("staleAt", { time: formatClock(lastUpdatedAt, locale) })
        : doc("staleNone")
      : lastUpdatedAt
        ? doc("updated", { when: updatedMinutesAgo != null ? formatAgo(updatedMinutesAgo, locale) : doc("at", { time: formatClock(lastUpdatedAt, locale) }) })
        : doc("first");

  return (
    <section aria-labelledby="live-notes-title" className="flex min-h-[16rem] flex-col rounded-lg bg-surface shadow-panel">
      <div className="flex flex-col gap-0.5 px-6 pt-5 pb-4">
        <h2 id="live-notes-title" className="truncate text-lg tracking-[-0.02em]">
          {title}
        </h2>
        <p className={cn("text-sm text-ink-2", health === "ok" && lastUpdatedAt && "text-green")} aria-live="polite">
          {t("where")} · {meta}
        </p>
      </div>

      {empty ? (
        <p className="px-6 pb-6 text-sm text-ink-3">{t("empty")}</p>
      ) : (
        <div className="flex flex-col pb-2">
          {notes.now && (
            <div className="mx-6 mb-4 rounded-md bg-blue-wash px-4 py-3">
              <p className="text-xs font-semibold tracking-wide text-blue uppercase">{t("now")}</p>
              <p className="mt-1 wrap-anywhere">{notes.now}</p>
            </div>
          )}
          <Block id="live-decisions" title={t("decisions")} emptyText={t("noDecisions")} count={notes.decisions.length}>
            <DecisionList items={notes.decisions.map((d) => ({ itemId: d.id, text: d.text }))} labelledBy="live-decisions" />
          </Block>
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
