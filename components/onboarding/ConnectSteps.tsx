"use client";

import { useTranslations } from "next-intl";
import { Suspense, use, useId, useState, type ReactNode } from "react";
import { CalendarResultBanner, ConnectCalendarButton } from "@/components/calendar/CalendarConnect";
import { IconCalendar, IconChevronDown } from "@/components/ui/icons";
import type { FormAction } from "@/components/ui/ConfirmAction";
import { SaveState, type SaveStatus } from "@/components/settings/SaveState";
import type { CalendarResult } from "@/lib/calendar/events";
import { cn } from "@/lib/utils";
import { DocPlaceTiles, type DocPlace } from "./DocPlaceTiles";
import { Announce, ConnectMoment, type ConnectState } from "./ConnectMoment";

// Kom igång's Kalender and Mötesdokument steps as two small moments (2026-11-29): one question, one
// action, and a check that draws itself when it is really done (connected; saved). The honest
// detail stays one tap away under "Hur funkar det?", never a wall of text. Both stay skippable.

/** The calendar step's body under its heading. */
export function CalendarMomentStep({
  connected,
  celebrate,
  result,
  weekCount,
  action,
  back,
  extra,
}: {
  connected: boolean;
  /** Just back from Google's consent, connected: play the moment (once). */
  celebrate: boolean;
  /** `?kalender=` after the consent: a refusal or failure keeps its banner. */
  result?: CalendarResult;
  /** How many meetings the next seven days hold (null: couldn't read; absent: not connected). */
  weekCount?: Promise<number | null> | null;
  action: FormAction;
  back: string;
  /** A quiet line under the moment (the förening's calendar choice lives in Inställningar). */
  extra?: ReactNode;
}) {
  const t = useTranslations("onboarding.calendar");
  const state: ConnectState = !connected ? "idle" : celebrate ? "celebrate" : "calm";
  return (
    <div className="flex flex-col gap-4">
      {result && result !== "ok" && <CalendarResultBanner result={result} />}
      <ConnectMoment
        state={state}
        label={t("connectButton")}
        button={<ConnectCalendarButton action={action} back={back} variant="primary" label={t("connectButton")} icon={<IconCalendar size={18} />} />}
        line={
          <Suspense fallback={<WeekLine count={null} celebrate={celebrate} />}>
            <WeekCount promise={weekCount ?? null} celebrate={celebrate} />
          </Suspense>
        }
      />
      {connected && extra}
    </div>
  );
}

function WeekCount({ promise, celebrate }: { promise: Promise<number | null> | null; celebrate: boolean }) {
  const count = promise ? use(promise) : null;
  return <WeekLine count={count} celebrate={celebrate} />;
}

/** "Klart! Vi ser 3 möten den närmaste veckan." (0: an empty week; null: just "connected", never "empty"). */
function WeekLine({ count, celebrate }: { count: number | null; celebrate: boolean }) {
  const t = useTranslations("onboarding.calendar");
  const tone = celebrate ? "done" : "calm";
  const text = count === null ? t(`${tone}Connected`) : count === 0 ? t(`${tone}Empty`) : t(`${tone}Week`, { count });
  return (
    <>
      <span data-week-line>{text}</span>
      {celebrate && <Announce text={text} />}
    </>
  );
}

export interface PlaceMoment {
  place: DocPlace;
  /** The check draws itself (just chosen and saved), else it is just there (done before). */
  drawn: boolean;
}

/** The documents' step body: the tiles, one line saying what the choice means, and "Hur funkar det?". */
export function DocPlaceMomentStep({
  value,
  onPick,
  status,
  moment,
  folderName,
  label,
  how,
  howOpen,
}: {
  value: DocPlace;
  onPick: (place: DocPlace) => void;
  status: SaveStatus;
  moment: PlaceMoment | null;
  /** The meeting folder, when one is chosen: the line names it. */
  folderName?: string | null;
  label: string;
  /** What "Hur funkar det?" opens (the chosen place's own detail). */
  how: ReactNode;
  /** Open from the start: something there needs to be seen (a result, a lost account, a chosen folder). */
  howOpen?: boolean;
}) {
  const t = useTranslations("onboarding.place");
  const shown = moment && moment.place === value ? moment : null;
  const line = shown ? lineFor(t, shown, folderName) : null;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        <DocPlaceTiles value={value} onChange={onPick} uploadEnabled label={label} confirmed={shown?.place ?? null} drawn={shown?.drawn ?? false} />
        {/* One slot, its height kept (two lines on a phone): saving, an error, or what the choice means. */}
        <div className="min-h-[2lh] text-sm">
          {status.state === "saving" || status.state === "error" ? (
            <SaveState status={status} />
          ) : (
            line && (
              <p key={`${shown!.place}-${shown!.drawn}`} data-place-line className={cn("text-ink", shown!.drawn && "animate-connect-line [animation-delay:120ms] motion-reduce:animate-none")}>
                {line}
              </p>
            )
          )}
          {shown?.drawn && line && <Announce text={line} />}
        </div>
      </div>
      <HowItWorks key={value} defaultOpen={howOpen}>
        {how}
      </HowItWorks>
    </div>
  );
}

function lineFor(t: ReturnType<typeof useTranslations<"onboarding.place">>, m: PlaceMoment, folderName?: string | null): string {
  const tone = m.drawn ? "chosen" : "calm";
  if (m.place === "upload") return t(`${tone}.upload`);
  return folderName ? t(`${tone}.driveFolder`, { folder: folderName }) : t(`${tone}.drive`);
}

/**
 * "Hur funkar det?": a quiet disclosure. Height on grid rows 0fr ↔ 1fr with the press spring
 * (instant under reduced motion); closed content is inert and hidden from everyone.
 */
export function HowItWorks({ children, defaultOpen = false }: { children: ReactNode; defaultOpen?: boolean }) {
  const t = useTranslations("onboarding.place");
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className="flex flex-col">
      <button
        type="button"
        className="-mx-2 inline-flex min-h-10 cursor-pointer items-center gap-2 self-start rounded-md px-2 text-sm font-medium text-ink-2 hover:bg-sunk hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue max-md:min-h-11"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        <IconChevronDown size={16} className={cn("transition-transform duration-200 ease-out motion-reduce:transition-none", !open && "-rotate-90")} />
        {t("how")}
      </button>
      <div
        className={cn(
          "grid transition-[grid-template-rows] duration-(--dur-press) ease-(--ease-press) motion-reduce:transition-none",
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <div id={id} inert={!open} className={cn("-mx-1 min-h-0 overflow-hidden px-1", !open && "invisible")}>
          <div className="pt-3 pb-1">{children}</div>
        </div>
      </div>
    </div>
  );
}
