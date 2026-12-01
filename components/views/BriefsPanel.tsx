"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button, Spinner } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Panel } from "@/components/ui/Panel";
import { Skeleton } from "@/components/ui/skeleton";
import type { SubjectDetail } from "@/lib/history/briefs-input";
import type { Brief, BriefLine, BriefSource } from "@/lib/history/types";
import { cn } from "@/lib/utils";

// The Översikt's headline (0083): per customer or subject, a short brief like a well-informed
// colleague would give before you meet them, with ONE "Nästa" and its source (▶). "Visa mer"
// opens the facts: what to keep an eye on, and the meetings with their decisions and tasks.
// The briefs are the viewer's own (built from what they may read); out of date ones are rebuilt
// in the background on open and the page refreshes. "Nästa" from out-of-date briefs is held back
// while they are rebuilt (it may no longer be true).

export interface BriefsPanelProps {
  orgId: string;
  briefs: Brief[];
  /** Per subject (same order): the meetings behind it, from the stored rows. */
  details: SubjectDetail[];
  /** Missing or built from another history: rebuilt on open. */
  stale: boolean;
  generatedAt: string | null;
  /** /design: never call the API. */
  demo?: boolean;
  /** /design: show the rebuilding state. */
  demoState?: "updating";
  now?: Date;
}

type Run = { state: "idle" } | { state: "updating" } | { state: "failed"; message: string | null };

export function BriefsPanel({ orgId, briefs, details, stale, generatedAt, demo = false, demoState, now = new Date() }: BriefsPanelProps) {
  const t = useTranslations("overview.briefs");
  const locale = useLocale();
  const router = useRouter();
  const [run, setRun] = useState<Run>((stale && !demo) || demoState === "updating" ? { state: "updating" } : { state: "idle" });
  const started = useRef(false);
  const [arrived, setArrived] = useState(false);

  const refresh = async () => {
    setRun({ state: "updating" });
    try {
      const res = await fetch(`/api/orgs/${orgId}/briefs`, { method: "POST" });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; fresh?: boolean; message?: string } | null;
      if (!res.ok || !json?.ok) {
        setRun({ state: "failed", message: json?.message ?? null });
        return;
      }
      setRun({ state: "idle" });
      if (json.fresh) {
        setArrived(true);
        router.refresh();
      }
    } catch {
      setRun({ state: "failed", message: null });
    }
  };

  useEffect(() => {
    if (!stale || demo || started.current) return;
    started.current = true;
    void refresh();
  }, [stale, demo]);

  const showNext = !stale || run.state === "failed" || demo;
  const fmt = (d: string) => shortDate(d, locale, now);

  return (
    <section aria-labelledby="briefs-title" className="flex flex-col gap-3">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <h2 id="briefs-title" className="text-lg font-semibold">
          {t("title")}
        </h2>
        <span className="text-sm text-ink-3" role="status" aria-live="polite">
          {run.state === "updating" && briefs.length > 0 && (
            <>
              <Spinner className="align-[-0.125em]" /> {t("updating")}
            </>
          )}
          {run.state === "failed" && (
            <span className="inline-flex items-center gap-2">
              {run.message ?? t("failed")}
              {generatedAt && briefs.length > 0 ? ` ${t("outdated", { date: fmt(generatedAt.slice(0, 10)) })}` : ""}
              <Button variant="ghost" size="sm" onClick={refresh}>
                {t("retry")}
              </Button>
            </span>
          )}
        </span>
      </div>
      {briefs.length === 0 ? (
        run.state === "updating" ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            <p className="text-sm text-ink-3">
              <Spinner className="align-[-0.125em]" /> {t("reading")}
            </p>
            {[0, 1].map((k) => (
              <Panel key={k} as="div" className="flex flex-col gap-3">
                <Skeleton className="h-5 w-48" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-4/5" />
                <Skeleton className="h-9 w-full" />
              </Panel>
            ))}
          </div>
        ) : (
          <EmptyState title={t("emptyTitle")}>
            <p>{t("empty")}</p>
          </EmptyState>
        )
      ) : (
        <ol className="flex flex-col gap-3">
          {briefs.map((b, i) => (
            <li
              key={`${b.subject}-${i}`}
              // Entrance only when briefs arrive after a rebuild (never on first paint).
              className={cn(arrived && "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 motion-safe:duration-300")}
              style={arrived ? { animationDelay: `${Math.min(i, 5) * 40}ms`, animationFillMode: "backwards" } : undefined}
            >
              <BriefCard orgId={orgId} brief={b} detail={details[i]} showNext={showNext} fmt={fmt} />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function BriefCard({ orgId, brief, detail, showNext, fmt }: { orgId: string; brief: Brief; detail?: SubjectDetail; showNext: boolean; fmt: (d: string) => string }) {
  const t = useTranslations("overview.briefs");
  const uid = useId();
  const [open, setOpen] = useState(false);
  const moreId = `${uid}-more`;
  const rowId = (meetingId: string) => `${uid}-m-${meetingId}`;

  /** ▶ to an imported meeting: open "Visa mer" and bring its row into view (the notes text is never stored). */
  const reveal = (id: string) => {
    setOpen(true);
    requestAnimationFrame(() => {
      const el = document.getElementById(rowId(id));
      if (!el) return;
      el.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      el.focus({ preventScroll: true });
    });
  };

  return (
    <Panel as="article" className="flex flex-col gap-3">
      <header className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 text-base leading-snug">
          <span className="font-semibold wrap-anywhere">{brief.subject}</span>
          {brief.description && <span className="text-ink-3"> · {brief.description}</span>}
        </h3>
        {(brief.urgency === "overdue" || brief.urgency === "soon") && (
          <Badge tone={brief.urgency === "overdue" ? "alert" : "info"}>{t(`urgency.${brief.urgency}`)}</Badge>
        )}
      </header>
      <p className="max-w-[68ch] text-ink-2">{brief.brief}</p>
      {showNext && brief.next && (
        <div className="flex items-start gap-3 rounded-md bg-sunk px-3 py-2.5">
          <span className="flex-none pt-px text-sm font-semibold text-ink">{t("next")}</span>
          <span className="min-w-0 flex-1 font-medium text-ink">{brief.next.text}</span>
          <SourceLink orgId={orgId} source={brief.next.source} fmt={fmt} onReveal={reveal} />
        </div>
      )}
      {showNext && !brief.next && <p className="text-sm text-ink-3">{t("nothing")}</p>}
      <div>
        <Button variant="ghost" size="sm" className="-ml-2 text-ink-3" aria-expanded={open} aria-controls={moreId} onClick={() => setOpen((o) => !o)}>
          {open ? t("less") : t("more")}
        </Button>
      </div>
      <div id={moreId} className={cn("grid transition-[grid-template-rows,opacity,margin] duration-200 ease-out motion-reduce:transition-none", open ? "grid-rows-[1fr] opacity-100" : "-mt-3 grid-rows-[0fr] opacity-0")} inert={!open}>
        <div className="min-h-0 overflow-hidden">
          <div className="flex flex-col gap-4 border-t border-line pt-4">
            {showNext && brief.watch.length > 0 && (
              <div className="flex flex-col gap-1">
                <h4 className="text-sm font-semibold">{t("watch")}</h4>
                <ul className="flex flex-col divide-y divide-line">
                  {brief.watch.map((w, k) => (
                    <WatchRow key={k} orgId={orgId} line={w} fmt={fmt} onReveal={reveal} />
                  ))}
                </ul>
              </div>
            )}
            {detail && detail.meetings.length > 0 && (
              <div className="flex flex-col gap-1">
                <h4 className="text-sm font-semibold">{t("timeline")}</h4>
                <ol className="flex flex-col divide-y divide-line">
                  {detail.meetings.map((m) => (
                    <li key={m.id} id={rowId(m.id)} tabIndex={-1} className="flex flex-col gap-1 py-2.5 outline-none focus-visible:bg-sunk">
                      <div className="flex items-baseline gap-2 text-sm">
                        <span className="tabular-nums text-ink-2">{fmt(m.date)}</span>
                        <span className="min-w-0 flex-1 truncate text-ink-3">{m.label ?? (m.source === "import" ? t("imported") : "")}</span>
                        {m.source === "simonsays" && (
                          <Link href={`/orgs/${orgId}/mote/${m.id}`} className={linkClass}>
                            <span aria-hidden="true" className="text-[0.7em]">
                              ▶
                            </span>
                            <span className="sr-only">{t("openMeeting")}</span>
                          </Link>
                        )}
                      </div>
                      {m.decisions.length > 0 && (
                        <ul className="flex flex-col gap-0.5 text-sm">
                          {m.decisions.map((d, k) => (
                            <li key={k}>
                              <span className="text-ink-3">{t("decisions")}: </span>
                              {d}
                            </li>
                          ))}
                        </ul>
                      )}
                      {m.tasks.length > 0 && (
                        <ul className="flex flex-col gap-0.5 text-sm">
                          {m.tasks.map((task, k) => (
                            <li key={k} className={cn(task.done === true && "text-ink-3")}>
                              <span className="text-ink-3">{t("tasks")}: </span>
                              {task.owner ? `${task.owner}: ` : ""}
                              {task.text}
                              {task.done === true ? ` (${t("done")})` : ""}
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </div>
        </div>
      </div>
    </Panel>
  );
}

function WatchRow({ orgId, line, fmt, onReveal }: { orgId: string; line: BriefLine; fmt: (d: string) => string; onReveal: (id: string) => void }) {
  return (
    <li className="flex items-start gap-3 py-2 text-sm">
      <span className="min-w-0 flex-1">{line.text}</span>
      <SourceLink orgId={orgId} source={line.source} fmt={fmt} onReveal={onReveal} />
    </li>
  );
}

const linkClass = cn(
  "inline-flex h-6 flex-none items-center gap-1 rounded-sm px-1.5 text-sm font-medium tabular-nums text-ink-2 no-underline",
  "transition-[background-color,color,scale] duration-150 ease-out hover:bg-board hover:text-ink active:scale-[0.96]",
  "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink",
);

/** "▶ 4 okt": an own meeting opens its page; imported notes open "Visa mer" at that meeting. */
function SourceLink({ orgId, source, fmt, onReveal }: { orgId: string; source: BriefSource; fmt: (d: string) => string; onReveal: (id: string) => void }) {
  const t = useTranslations("overview.briefs");
  const date = fmt(source.date);
  const body = (
    <>
      <span aria-hidden="true" className="text-[0.7em]">
        ▶
      </span>
      {date}
    </>
  );
  if (source.source === "simonsays") {
    return (
      <Link href={`/orgs/${orgId}/mote/${source.id}`} className={linkClass} aria-label={t("source", { date })}>
        {body}
      </Link>
    );
  }
  return (
    <button type="button" className={linkClass} aria-label={t("source", { date })} onClick={() => onReveal(source.id)}>
      {body}
    </button>
  );
}

/** "4 okt", or "4 okt 2025" in another year. */
export function shortDate(date: string, locale: string, now: Date): string {
  const d = new Date(`${date.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  const sameYear = d.getUTCFullYear() === now.getUTCFullYear();
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "sv-SE", { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }), timeZone: "UTC" })
    .format(d)
    .replace(".", "");
}
