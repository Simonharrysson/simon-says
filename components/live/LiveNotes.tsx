"use client";

import { useLocale, useTranslations } from "next-intl";
import { MeetingDocument, type DocumentPerson } from "@/components/document/MeetingDocument";
import { IconExternal } from "@/components/ui/icons";
import type { MeetingDocument as MeetingDocumentModel } from "@/lib/document/model";
import type { EditResult, LineOp } from "@/lib/document/ops";
import { formatAgo, formatClock } from "@/lib/format";
import type { DocHealth } from "@/lib/ui/live-status";
import { cn } from "@/lib/utils";

/**
 * The live page's main content in every kind of meeting (Privat too): the meeting's protocol as one
 * document (components/document), filling in while the notes engine writes, editable line by line
 * for a member (spec 2026-12-02, PR A). Above it, where the notes are written and how fresh they
 * are. A meeting with a Google Doc links to it from here; one without ("Ladda upp", 0074) is written
 * only here. The panel keeps its height from the start (no jump when the first notes come), and
 * every state is said: waiting for the first notes, fresh, behind, paused.
 */
export function LiveNotes({
  doc: document,
  people,
  onEdit,
  untickable,
  initialEditing,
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
  doc: MeetingDocumentModel | undefined;
  /** The org's people (who a task is for), when the viewer may edit. */
  people?: DocumentPerson[];
  /** Task lines the viewer may not tick. */
  untickable?: string[];
  /** The viewer may edit: one line change, resolved once the server has it. */
  onEdit?: (op: LineOp) => Promise<EditResult>;
  /** /design: a line open in the editor. */
  initialEditing?: string;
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
      <MeetingDocument doc={document} people={people} onEdit={onEdit} untickable={untickable} initialEditing={initialEditing} live header showTitle={false} className="border-t border-line pb-2 [&>div:first-child]:pt-4" />
    </section>
  );
}
