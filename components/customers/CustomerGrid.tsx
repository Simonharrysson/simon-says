"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useFlipGrid } from "@/components/motion/useFlip";
import { Button, Spinner } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { Skeleton } from "@/components/ui/skeleton";
import type { CustomerCard } from "@/lib/customers/cards";
import { shortDate } from "@/lib/customers/date";
import { cn } from "@/lib/utils";
import { CustomerDetail } from "./CustomerDetail";
import { CustomerLogo } from "./CustomerLogo";

// Kunder (0086): ONE calm grid of customers. Each card holds only the icon or monogram, the name,
// a 2–4 word description, ONE dated fact from the notes, and the day of the last meeting. A card
// opens the customer (its page when it is a customer record, else a dialog with the same detail).
// Out-of-date briefs are rebuilt in the background on open; while they are, the dated line is held
// back (it may no longer be the right one) and the cards reorder with a FLIP when they arrive.

export interface CustomerGridProps {
  orgId: string;
  cards: CustomerCard[];
  stale: boolean;
  generatedAt: string | null;
  /** /design: never call the API. */
  demo?: boolean;
  demoState?: "updating";
  now?: Date;
}

type Run = { state: "idle" } | { state: "updating" } | { state: "failed"; message: string | null };

export const logoSrc = (orgId: string, c: Pick<CustomerCard, "id" | "logoAt">) =>
  c.id && c.logoAt ? `/api/orgs/${orgId}/customers/${c.id}/logo?v=${encodeURIComponent(Date.parse(c.logoAt).toString(36))}` : null;

export function CustomerGrid({ orgId, cards, stale, generatedAt, demo = false, demoState, now = new Date() }: CustomerGridProps) {
  const t = useTranslations("foretag.customers");
  const locale = useLocale();
  const router = useRouter();
  const [run, setRun] = useState<Run>((stale && !demo) || demoState === "updating" ? { state: "updating" } : { state: "idle" });
  const started = useRef(false);
  const list = useRef<HTMLOListElement>(null);
  const [open, setOpen] = useState<string | null>(null);
  useFlipGrid(list, cards.map((c) => c.key));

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
      if (json.fresh) router.refresh();
    } catch {
      setRun({ state: "failed", message: null });
    }
  };

  useEffect(() => {
    if (!stale || demo || started.current) return;
    started.current = true;
    void refresh();
    // Once per mount: a rebuild that is still stale after it is not retried in a loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stale, demo]);

  const fmt = (d: string) => shortDate(d, locale, now);
  const showLine = !stale || run.state === "failed" || demo;
  const dialogCard = open ? cards.find((c) => c.key === open) : undefined;

  return (
    <section aria-labelledby="customers-title" className="flex flex-col gap-4">
      <div className="flex min-h-8 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="customers-title" className="text-lg font-semibold">
          {t("title")}
        </h2>
        <span className="text-sm text-ink-3" role="status" aria-live="polite">
          {run.state === "updating" && cards.length > 0 && (
            <>
              <Spinner className="align-[-0.125em]" /> {t("updating")}
            </>
          )}
          {run.state === "failed" && (
            <span className="inline-flex items-center gap-2">
              {run.message ?? t("failed")}
              {generatedAt && cards.length > 0 ? ` ${t("outdated", { date: fmt(generatedAt.slice(0, 10)) })}` : ""}
              <Button variant="ghost" size="sm" onClick={refresh}>
                {t("retry")}
              </Button>
            </span>
          )}
        </span>
      </div>
      <p className="-mt-2 text-sm text-ink-3">{t("intro")}</p>

      {cards.length === 0 ? (
        run.state === "updating" ? (
          <div aria-busy="true" className="flex flex-col gap-3">
            <p className="text-sm text-ink-3">
              <Spinner className="align-[-0.125em]" /> {t("reading")}
            </p>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {[0, 1, 2].map((k) => (
                <div key={k} data-slot="card" className="flex h-[9.5rem] flex-col gap-3 rounded-lg bg-surface p-5 shadow-panel">
                  <div className="flex items-center gap-3">
                    <Skeleton className="size-10 rounded-md" />
                    <Skeleton className="h-5 w-32" />
                  </div>
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-2/3" />
                </div>
              ))}
            </div>
          </div>
        ) : (
          <EmptyState title={t("emptyTitle")}>
            <p>{t("emptyText")}</p>
          </EmptyState>
        )
      ) : (
        <ol ref={list} className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {cards.map((c) => (
            <li key={c.key} data-flip={c.key} className="min-w-0 self-start">
              <Card orgId={orgId} card={c} showLine={showLine} fmt={fmt} onOpen={() => setOpen(c.key)} />
            </li>
          ))}
        </ol>
      )}

      <Dialog open={Boolean(dialogCard)} onOpenChange={(o) => !o && setOpen(null)}>
        {dialogCard && (
          <DialogContent className="w-[min(40rem,calc(100vw-2rem))] p-6" aria-describedby={undefined}>
            <DialogTitle className="sr-only">{dialogCard.name}</DialogTitle>
            <CustomerDetail orgId={orgId} card={dialogCard} showLines={showLine} now={now} demo={demo} />
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}

const cardClass = cn(
  "group/card flex w-full flex-col gap-3 rounded-lg bg-surface p-5 text-left text-ink no-underline shadow-panel",
  // Clickable: a gentle lift on hover, a press on click; none of it under reduced motion.
  "transition-[translate,box-shadow,scale] duration-200 ease-out hover:shadow-lift motion-safe:hover:-translate-y-0.5 motion-safe:active:scale-[0.99]",
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
);

function Card({ orgId, card, showLine, fmt, onOpen }: { orgId: string; card: CustomerCard; showLine: boolean; fmt: (d: string) => string; onOpen: () => void }) {
  const t = useTranslations("foretag.customers");
  const body = (
    <>
      <div className="flex min-w-0 items-center gap-3">
        <CustomerLogo name={card.name} src={logoSrc(orgId, card)} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold leading-snug">{card.name}</p>
          <p className="truncate text-sm text-ink-3">{card.description ?? card.website ?? " "}</p>
        </div>
      </div>
      {card.line && (
        // Space kept while the line is held back (briefs rebuilding): no jump when it appears.
        <p className="line-clamp-2 min-h-[2lh] text-sm text-ink-2">
          {showLine ? (
            <>
              <span className="tabular-nums text-ink-3">{fmt(card.line.source.date)}: </span>
              {card.line.text}
            </>
          ) : null}
        </p>
      )}
      {card.lastMet && <p className="text-xs tabular-nums text-ink-3">{t("lastMet", { date: fmt(card.lastMet) })}</p>}
    </>
  );
  if (card.id)
    return (
      <Link href={`/orgs/${orgId}/kund/${card.id}`} className={cardClass}>
        {body}
      </Link>
    );
  return (
    <button type="button" className={cardClass} onClick={onOpen}>
      {body}
    </button>
  );
}
