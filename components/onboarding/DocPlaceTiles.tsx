"use client";

import { useTranslations } from "next-intl";
import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { tileClass } from "@/components/ui/tile";
import { cn } from "@/lib/utils";
import { DrawnCheck } from "./ConnectMoment";

// "Var ska mötesdokumenten ligga?" (Kom igång and Inställningar → Möten): three square tiles, one
// radio group. Google Drive is today's flow (the folder card under it). OneDrive and Ladda upp are
// shown but "Kommer snart": not clickable (aria-disabled), a tooltip says why. `uploadEnabled` is the
// hook for the upload PR (minutes kept in Simon Says, Word/PDF download, old minutes uploaded).
// Unchosen: the grey tile fill (no frame: a frame inside a card is a box in a box). Chosen: a
// blue ring and a blue tint. Tiles are controls (role=radio), framed on purpose.

export type DocPlace = "drive" | "onedrive" | "upload";

export interface DocPlaceTilesProps {
  value: DocPlace;
  onChange: (place: DocPlace) => void;
  /** Ladda upp works (the upload PR turns this on); off: "Kommer snart". */
  uploadEnabled?: boolean;
  /** Names the group for assistive tech (the step's or section's heading). */
  label: string;
  /** Kom igång: the place chosen and saved gets a green check in its corner (`drawn`: it draws itself now). */
  confirmed?: DocPlace | null;
  drawn?: boolean;
}

/** Google Drive's mark, full colour (Google's 2020 product icon), decorative next to its name. */
export function DriveMark({ size = 36 }: { size?: number }) {
  return (
    <svg viewBox="0 0 87.3 78" width={size} height={(size * 78) / 87.3} aria-hidden="true" focusable="false" className="shrink-0">
      <path d="m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8h-27.5c0 1.55.4 3.1 1.2 4.5z" fill="#0066da" />
      <path d="m43.65 25-13.75-23.8c-1.35.8-2.5 1.9-3.3 3.3l-25.4 44a9.06 9.06 0 0 0 -1.2 4.5h27.5z" fill="#00ac47" />
      <path d="m73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5h-27.502l5.852 11.5z" fill="#ea4335" />
      <path d="m43.65 25 13.75-23.8c-1.35-.8-2.9-1.2-4.5-1.2h-18.5c-1.6 0-3.15.45-4.5 1.2z" fill="#00832d" />
      <path d="m59.8 53h-32.3l-13.75 23.8c1.35.8 2.9 1.2 4.5 1.2h50.8c1.6 0 3.15-.45 4.5-1.2z" fill="#2684fc" />
      <path d="m73.4 26.5-12.7-22c-.8-1.4-1.95-2.5-3.3-3.3l-13.75 23.8 16.15 28h27.45c0-1.55-.4-3.1-1.2-4.5z" fill="#ffba00" />
    </svg>
  );
}

/** Microsoft OneDrive's mark (the 2025 icon, public/brand/onedrive.svg), sized so it never shifts. */
function OneDriveMark({ size = 40 }: { size?: number }) {
  // eslint-disable-next-line @next/next/no-img-element -- a static, sized SVG; nothing to optimise
  return <img src="/brand/onedrive.svg" alt="" width={size} height={Math.round((size * 430.85) / 648.03)} className="shrink-0" />;
}

function UploadMark({ size = 36 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" className="shrink-0 text-ink-2">
      <path d="M12 15V4" />
      <path d="m7.5 8.5 4.5-4.5 4.5 4.5" />
      <path d="M4.5 14.5v3a2.5 2.5 0 0 0 2.5 2.5h10a2.5 2.5 0 0 0 2.5-2.5v-3" />
    </svg>
  );
}

export interface ChoiceTile<T extends string> {
  id: T;
  label: string;
  mark: ReactNode;
  /** A short line under the label (Vad är ni?'s tiles). */
  text?: string;
  /** False: "Kommer snart" (aria-disabled, not clickable, a tooltip says why). */
  enabled?: boolean;
}

/**
 * Big square choice tiles as one radio group (Vad är ni? and the documents' place): arrows move
 * between the tiles that work; a tile that doesn't is shown with "Kommer snart".
 */
export function ChoiceTiles<T extends string>({
  tiles,
  value,
  onChange,
  label,
  className,
  confirmed = null,
  drawn = false,
}: {
  tiles: ChoiceTile<T>[];
  value: T;
  onChange: (id: T) => void;
  label: string;
  className?: string;
  /** The chosen tile that is saved and done (Kom igång): a green check in its corner. */
  confirmed?: T | null;
  /** The check draws itself (just chosen), else it is just there. */
  drawn?: boolean;
}) {
  const t = useTranslations("onboarding.place");
  const refs = useRef<Partial<Record<T, HTMLButtonElement | null>>>({});
  const enabled = tiles.filter((x) => x.enabled !== false).map((x) => x.id);
  const onKey = (e: KeyboardEvent) => {
    const dir = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!dir || enabled.length < 2) return;
    e.preventDefault();
    const next = enabled[(enabled.indexOf(value) + dir + enabled.length) % enabled.length];
    onChange(next);
    refs.current[next]?.focus();
  };

  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onKey} className={cn("grid grid-cols-3 gap-3 max-[22rem]:gap-2", className)}>
      {tiles.map((tile) => {
        const works = tile.enabled !== false;
        const on = works && value === tile.id;
        return (
          <button
            key={tile.id}
            ref={(el) => {
              refs.current[tile.id] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            aria-disabled={works ? undefined : true}
            tabIndex={on || (!enabled.includes(value) && tile.id === enabled[0]) ? 0 : -1}
            title={works ? undefined : t("soonTooltip")}
            data-tile={tile.id}
            onClick={() => works && onChange(tile.id)}
            className={cn(
              "relative flex h-32 flex-col items-center justify-center gap-2 rounded-lg p-2 text-center text-sm font-medium",
              "transition-[box-shadow,background-color,scale] duration-200 ease-out motion-reduce:transition-none",
              "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue",
              works ? "press cursor-pointer" : "cursor-not-allowed text-ink-3",
              on ? "bg-blue-wash shadow-[0_0_0_2px_var(--blue)]" : tileClass,
              !works && "hover:bg-[color-mix(in_srgb,var(--ink)_10%,var(--surface))]",
            )}
          >
            {/* In the corner, out of the flow: nothing in the tile moves when it appears. */}
            {on && confirmed === tile.id && <DrawnCheck key={drawn ? "drawn" : "still"} size="sm" draw={drawn} className="absolute top-2 right-2" />}
            <span className={cn("grid h-10 place-items-center", !works && "opacity-55 grayscale-[35%]")}>{tile.mark}</span>
            <span className="leading-tight">{tile.label}</span>
            {tile.text && <span className="text-xs leading-snug font-normal text-ink-2 max-[30rem]:sr-only">{tile.text}</span>}
            {/* The badge's line is always there, so a label never moves when a tile starts to work. */}
            {!tile.text && (
              <span className="flex h-5 items-center">
                {!works && (
                  <Badge tone="neutral" className="max-[24rem]:px-1.5">
                    {t("soon")}
                  </Badge>
                )}
              </span>
            )}
            {!works && <span className="sr-only">{t("soonTooltip")}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function DocPlaceTiles({ value, onChange, uploadEnabled = false, label, confirmed = null, drawn = false }: DocPlaceTilesProps) {
  const t = useTranslations("onboarding.place");
  return (
    <ChoiceTiles
      label={label}
      value={value}
      onChange={onChange}
      confirmed={confirmed}
      drawn={drawn}
      tiles={[
        { id: "drive", label: t("drive"), mark: <DriveMark /> },
        { id: "onedrive", label: t("onedrive"), mark: <OneDriveMark />, enabled: false },
        { id: "upload", label: t("upload"), mark: <UploadMark />, enabled: uploadEnabled },
      ]}
    />
  );
}
