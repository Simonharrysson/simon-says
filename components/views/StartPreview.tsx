"use client";

import { useId, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { useSlider } from "@/components/motion/Slider";
import { AppLink } from "@/components/ui/AppLink";
import { ButtonLink } from "@/components/ui/button";
import { IconMic } from "@/components/ui/icons";
import type { PreviewBlock } from "@/lib/meetings/start-preview";
import { cn } from "@/lib/utils";
import { PAGE_HEIGHT } from "./doc-page";

/** One template as the card offers it: plain data, its Doc already laid out on the server. */
export interface PreviewTemplate {
  key: string;
  name: string;
  /** The start screen's `?mall=` for it. */
  param: string;
  blocks: PreviewBlock[];
  /** What tells it apart ("Agenda: Godkänn dagordning, Övrigt · numrerad"), shown under the picker. */
  description?: string;
}

export interface StartPreviewProps {
  templates: PreviewTemplate[];
  /** Preselected: the viewer's last used here, else the förening's default. */
  initialKey: string;
  /** "/meetings/ny/<org>" (with `?event=` when the calendar event is now); `mall` is added. */
  startHref: string;
  /** Hide the picker (a prepared agenda: its Doc exists, its format is chosen). */
  fixed?: boolean;
  /** "Förbered": the existing agenda prep, a quiet secondary link. */
  prepare?: { href: string; label: string } | null;
  /** More quiet links beside Förbered (the agenda Doc, Ändra). */
  links?: ReactNode;
}

const withParam = (href: string, key: string, value: string) => `${href}${href.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(value)}`;

/**
 * The Nästa möte card's start: a template picker, the page "Starta mötet" will create (built from
 * the Doc writer's own sources, lib/meetings/start-preview.ts), and one primary action. The page
 * has a fixed height (a long agenda fades out at the bottom), so switching templates never moves
 * the card; the new page cross-fades in on a switch only, never on load.
 */
export function StartPreview({ templates, initialKey, startHref, fixed, prepare, links }: StartPreviewProps) {
  const t = useTranslations("start.hero");
  const [key, setKey] = useState(() => (templates.some((x) => x.key === initialKey) ? initialKey : templates[0]?.key));
  const [switched, setSwitched] = useState(false);
  const chosen = templates.find((x) => x.key === key) ?? templates[0];
  const slider = useSlider<HTMLDivElement>(key);
  const describedBy = useId();
  if (!chosen) return null;
  const href = fixed ? startHref : withParam(startHref, "mall", chosen.param);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {!fixed && templates.length > 1 && (
        <div className="flex min-w-0 flex-col gap-1.5">
          <div
            ref={slider.ref}
            role="group"
            aria-label={t("templateLabel")}
            data-slider={slider.ready || undefined}
            className="relative flex max-w-full self-start overflow-x-auto rounded-md bg-sunk p-1 [scrollbar-width:none]"
          >
            <span aria-hidden="true" data-slider-mark="active" className="pointer-events-none absolute top-0 left-0 rounded-[5px] bg-surface shadow-[0_1px_2px_rgb(0_0_0/0.08)]" style={slider.activeStyle} />
            {templates.map((x) => {
              const on = x.key === chosen.key;
              return (
                <button
                  key={x.key}
                  type="button"
                  aria-pressed={on}
                  aria-describedby={on && chosen.description ? describedBy : undefined}
                  title={x.description}
                  data-slider-key={x.key}
                  onClick={() => {
                    if (on) return;
                    setSwitched(true);
                    setKey(x.key);
                  }}
                  className={cn(
                    "relative z-[1] h-8 shrink-0 rounded-[5px] px-3 text-sm whitespace-nowrap transition-colors duration-150 active:scale-[0.97] motion-reduce:active:scale-100",
                    on ? "font-medium text-ink" : "text-ink-3 hover:text-ink-2",
                    // Before the marker is measured (server HTML), the chosen one carries its own pill.
                    on && !slider.ready && "bg-surface",
                  )}
                >
                  {x.name}
                </button>
              );
            })}
          </div>
          {/* One line, always there: switching never moves the page below. */}
          <p id={describedBy} className="h-4 truncate text-xs leading-4 text-ink-3" title={chosen.description}>
            {chosen.description}
          </p>
        </div>
      )}
      <DocPage key={chosen.key} blocks={chosen.blocks} animate={switched} label={t("previewLabel", { name: chosen.name })} />
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-5">
        <ButtonLink href={href} variant="primary" size="lg" icon={<IconMic />} className="max-sm:w-full">
          {t("startPrepared")}
        </ButtonLink>
        {(prepare || links) && (
          <span className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm sm:justify-start">
            {prepare && (
              <AppLink href={prepare.href} className="text-ink-2">
                {prepare.label}
              </AppLink>
            )}
            {links}
          </span>
        )}
      </div>
    </div>
  );
}

/** The document, small and calm: a paper tint (no border inside the card), real text, quiet bars. Also Mallar's review (0093). */
export function DocPage({ blocks, animate, label }: { blocks: PreviewBlock[]; animate: boolean; label: string }) {
  return (
    <figure aria-label={label} className={cn("relative w-full max-w-xl overflow-hidden rounded-md bg-sunk", PAGE_HEIGHT)}>
      <div className={cn("flex flex-col gap-1 px-5 pt-4 pb-10 text-[13px] leading-5 text-ink-2 sm:px-7 sm:pt-5", animate && "animate-panel-in")}>
        {blocks.map((b, i) => (
          <Block key={i} block={b} first={i === 0} />
        ))}
      </div>
      {/* The rest of a long page fades out; nothing is hidden that the Doc won't have. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-sunk to-transparent" />
    </figure>
  );
}

function Block({ block: b, first }: { block: PreviewBlock; first: boolean }) {
  const t = useTranslations("start.hero");
  switch (b.type) {
    case "title":
      return (
        <p data-line className="text-base font-semibold tracking-[-0.01em] text-ink">
          {b.text}
        </p>
      );
    case "heading":
      return (
        <p data-line className={cn("text-[13px] font-semibold text-ink", !first && "mt-2")}>
          {b.text}
        </p>
      );
    case "field":
      return (
        <p className="flex gap-3">
          <span className="w-24 flex-none text-ink-3">{b.label}</span>
          {b.value ? <span className="tabular-nums">{b.value}</span> : b.atStart ? <span className="text-ink-3 italic">{t("atStart")}</span> : <Bar width={28} />}
        </p>
      );
    case "item":
      return (
        <p className="flex gap-2">
          {b.number !== null && <span className="w-4 flex-none text-right text-ink-3 tabular-nums">{b.number}.</span>}
          <span data-line className="min-w-0 wrap-anywhere">
            {b.text}
          </span>
        </p>
      );
    case "subitem":
      return <p className="pl-8 wrap-anywhere text-ink-3">{b.text}</p>;
    case "para":
      return <p className="mt-2 wrap-anywhere text-ink-3">{b.text}</p>;
    case "topic":
      // A talking point's heading, still to come: a stronger, shorter bar.
      return (
        <p className={cn("flex h-5 items-center", !first && "mt-2")} aria-hidden="true">
          <span className="inline-block h-2 rounded-full bg-ink/25" style={{ width: `${b.width}%` }} />
        </p>
      );
    case "placeholder":
      return (
        <p className="flex items-center gap-2" aria-hidden="true">
          {b.mark && <span className="w-3 flex-none text-ink-3">{b.mark}</span>}
          <Bar width={b.width} />
        </p>
      );
  }
}

/** A quiet line of text still to come. */
function Bar({ width }: { width: number }) {
  return <span aria-hidden="true" className="inline-block h-1.5 rounded-full bg-ink/10" style={{ width: `${width}%` }} />;
}
