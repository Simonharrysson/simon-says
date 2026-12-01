"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import type { CustomerCard } from "@/lib/customers/cards";
import { shortDate } from "@/lib/customers/date";
import type { SubjectDetail } from "@/lib/history/briefs-input";
import type { BriefLine, BriefSource } from "@/lib/history/types";
import { cn } from "@/lib/utils";
import { CustomerLogo } from "./CustomerLogo";
import { logoSrc } from "./CustomerGrid";

// One customer (0085): the brief (one line per idea), the dated facts from the notes with their
// source (▶) and "Gjort" for a promise, and every meeting with them (▶ opens a Simon Says
// meeting; an imported one is shown here: its decisions and tasks, never the notes text). Only what
// the notes or the app say: nothing is called late, open or waiting.

export interface DetailMeeting {
  id: string;
  date: string;
  source: "import" | "simonsays";
  label: string | null;
  /** A Simon Says meeting still running: ▶ opens the live page. */
  live?: boolean;
  decisions: string[];
  tasks: { text: string; owner: string | null; done: boolean | null }[];
}

/** The brief's meetings and the customer's own (calendar) meetings, newest first, once each. */
export function detailMeetings(detail: SubjectDetail | null, own: DetailMeeting[] = []): DetailMeeting[] {
  const by = new Map<string, DetailMeeting>();
  for (const m of detail?.meetings ?? []) by.set(m.id, m);
  for (const m of own) by.set(m.id, { ...m, decisions: by.get(m.id)?.decisions ?? m.decisions, tasks: by.get(m.id)?.tasks ?? m.tasks });
  return [...by.values()].sort((a, b) => b.date.localeCompare(a.date));
}

export function CustomerDetail({
  orgId,
  card,
  meetings,
  showLines = true,
  now = new Date(),
  demo = false,
  headingLevel = 2,
}: {
  orgId: string;
  card: CustomerCard;
  /** Defaults to the brief's meetings. */
  meetings?: DetailMeeting[];
  showLines?: boolean;
  now?: Date;
  demo?: boolean;
  /** 1 on the customer's page. */
  headingLevel?: 1 | 2;
}) {
  const t = useTranslations("foretag.customers");
  const locale = useLocale();
  const uid = useId();
  const fmt = (d: string) => shortDate(d, locale, now);
  const rows = meetings ?? detailMeetings(card.detail);
  const rowId = (id: string) => `${uid}-m-${id}`;
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<{ text: string; undo?: BriefLine } | null>(null);
  const brief = card.brief;
  const lineKey = (l: BriefLine) => `${l.source.id}:${l.item ?? l.text}`;
  const lines = showLines && brief ? [brief.next, ...brief.watch].filter((l): l is BriefLine => Boolean(l) && !hidden.has(lineKey(l!))) : [];
  const sentences = brief ? (brief.brief.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g) ?? [brief.brief]).map((s) => s.trim()).filter(Boolean) : [];
  const H = headingLevel === 1 ? "h1" : "h2";

  const reveal = (id: string) => {
    const el = document.getElementById(rowId(id));
    if (!el) return;
    el.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    el.focus({ preventScroll: true });
  };

  const mark = async (l: BriefLine, undo = false) => {
    if (!l.item) return;
    setHidden((h) => {
      const n = new Set(h);
      if (undo) n.delete(lineKey(l));
      else n.add(lineKey(l));
      return n;
    });
    setStatus(undo ? null : { text: t("doneSaved"), undo: l });
    if (demo) return;
    try {
      const res = await fetch(`/api/orgs/${orgId}/customers/done`, {
        method: undo ? "DELETE" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ source: l.source.id, item: l.item }),
      });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      setHidden((h) => {
        const n = new Set(h);
        if (undo) n.add(lineKey(l));
        else n.delete(lineKey(l));
        return n;
      });
      setStatus({ text: t("doneFailed") });
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <header className="flex items-center gap-4">
        <CustomerLogo name={card.name} src={logoSrc(orgId, card)} size={56} />
        <div className="min-w-0">
          <H className={cn("font-semibold wrap-anywhere", headingLevel === 1 ? "text-2xl" : "text-xl")}>{card.name}</H>
          <p className="text-sm text-ink-3">{[card.description, card.website].filter(Boolean).join(" · ") || " "}</p>
        </div>
      </header>

      {sentences.length > 0 && (
        <section aria-labelledby={`${uid}-about`} className="flex flex-col gap-1.5">
          <h3 id={`${uid}-about`} className="text-sm font-semibold text-ink-3">
            {t("about")}
          </h3>
          {sentences.map((s, i) => (
            <p key={i} className="max-w-[60ch] text-ink-2">
              {s}
            </p>
          ))}
        </section>
      )}

      {(lines.length > 0 || status) && (
        <section aria-labelledby={`${uid}-notes`} className="flex flex-col gap-1">
          <div className="flex min-h-6 flex-wrap items-baseline justify-between gap-2">
            <h3 id={`${uid}-notes`} className="text-sm font-semibold text-ink-3">
              {t("fromNotes")}
            </h3>
            <span role="status" aria-live="polite" className="inline-flex items-center gap-2 text-sm text-ink-3">
              {status?.text}
              {status?.undo && (
                <Button variant="ghost" size="sm" onClick={() => void mark(status.undo!, true)}>
                  {t("undo")}
                </Button>
              )}
            </span>
          </div>
          <ul className="flex flex-col divide-y divide-line">
            {lines.map((l) => (
              <li key={lineKey(l)} className="flex items-start gap-3 py-2.5 text-sm motion-safe:animate-in motion-safe:fade-in">
                <span className="min-w-0 flex-1">
                  <span className="tabular-nums text-ink-3">{fmt(l.source.date)}: </span>
                  {l.text}
                </span>
                <SourceLink orgId={orgId} source={l.source} fmt={fmt} onReveal={reveal} />
                {l.kind === "promise" && l.item && (
                  <Button variant="secondary" size="sm" className="flex-none" aria-label={t("doneAria", { text: l.text })} onClick={() => void mark(l)}>
                    {t("done")} ✓
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {rows.length > 0 && (
        <section aria-labelledby={`${uid}-history`} className="flex flex-col gap-1">
          <h3 id={`${uid}-history`} className="text-sm font-semibold text-ink-3">
            {t("history")}
          </h3>
          <ol className="flex flex-col divide-y divide-line">
            {rows.map((m) => (
              <li key={m.id} id={rowId(m.id)} tabIndex={-1} className="flex flex-col gap-1 py-2.5 outline-none focus-visible:bg-sunk">
                <div className="flex items-baseline gap-2 text-sm">
                  <span className="tabular-nums text-ink-2">{fmt(m.date)}</span>
                  <span className="min-w-0 flex-1 truncate text-ink-3">{m.label ?? (m.source === "import" ? t("imported") : "")}</span>
                  {m.source === "simonsays" && (
                    <Link href={m.live ? `/meetings/${m.id}` : `/orgs/${orgId}/mote/${m.id}`} className={linkClass}>
                      <span aria-hidden="true" className="text-[0.7em]">
                        ▶
                      </span>
                      <span className="sr-only">{t("openMeeting")}</span>
                    </Link>
                  )}
                </div>
                {m.decisions.map((d, k) => (
                  <p key={`d${k}`} className="text-sm">
                    <span className="text-ink-3">{t("decisionsLabel")}: </span>
                    {d}
                  </p>
                ))}
                {m.tasks.map((task, k) => (
                  <p key={`t${k}`} className={cn("text-sm", task.done === true && "text-ink-3")}>
                    <span className="text-ink-3">{t("tasksLabel")}: </span>
                    {task.owner ? `${task.owner}: ` : ""}
                    {task.text}
                    {task.done === true ? ` (${t("taskDone")})` : ""}
                  </p>
                ))}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

const linkClass = cn(
  "inline-flex h-6 flex-none items-center gap-1 rounded-sm px-1.5 text-sm font-medium tabular-nums text-ink-2 no-underline",
  "transition-[background-color,color,scale] duration-150 ease-out hover:bg-board hover:text-ink active:scale-[0.96]",
  "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink",
);

/** "▶": a Simon Says meeting opens its page; imported notes scroll to their row below. */
function SourceLink({ orgId, source, fmt, onReveal }: { orgId: string; source: BriefSource; fmt: (d: string) => string; onReveal: (id: string) => void }) {
  const t = useTranslations("foretag.customers");
  const label = t("source", { date: fmt(source.date) });
  const body = (
    <span aria-hidden="true" className="text-[0.7em]">
      ▶
    </span>
  );
  if (source.source === "simonsays")
    return (
      <Link href={`/orgs/${orgId}/mote/${source.id}`} className={linkClass} aria-label={label}>
        {body}
      </Link>
    );
  return (
    <button type="button" className={linkClass} aria-label={label} onClick={() => onReveal(source.id)}>
      {body}
    </button>
  );
}
