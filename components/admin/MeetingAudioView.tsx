"use client";

import { useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { formatMegabytes } from "@/components/admin/AudioList";
import { buttonVariants } from "@/components/ui/button";
import { IconDownload, IconPlay } from "@/components/ui/icons";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel, panelIntroClass } from "@/components/ui/Panel";
import type { MeetingAudio } from "@/lib/admin/audio";
import { chunkAt, lineAt } from "@/lib/admin/audio-timeline";
import { formatDuration, formatMeetingDate } from "@/lib/format";
import { intlTag, TIME_ZONE, toLocale } from "@/lib/i18n/config";
import { cn } from "@/lib/utils";

const RETENTION_DAYS = 90;

/**
 * /admin/ljud/<meeting>: the meeting's saved audio (one player that plays the ~30 s parts in a
 * row) beside its transcript. The line being heard is marked; a line's time starts the audio there.
 */
export function MeetingAudioView({ data }: { data: MeetingAudio }) {
  const t = useTranslations("admin");
  const locale = toLocale(useLocale());
  const tag = intlTag(locale);
  const { meeting, chunks, transcript } = data;
  const audio = useRef<HTMLAudioElement | null>(null);
  const [current, setCurrent] = useState(0);
  /** The wall-clock time being heard (ms), null before anything plays. */
  const [heardAt, setHeardAt] = useState<number | null>(null);
  const pendingSeek = useRef<number | null>(null);

  const clock = useMemo(
    () => new Intl.DateTimeFormat(tag, { timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }),
    [tag],
  );
  const date = formatMeetingDate(meeting.startedAt, new Date(), locale);
  const deleteDate = meeting.endedAt
    ? new Intl.DateTimeFormat(tag, { timeZone: TIME_ZONE, day: "numeric", month: "long", year: "numeric" }).format(
        new Date(Date.parse(meeting.endedAt) + RETENTION_DAYS * 86_400_000),
      )
    : null;
  const src = (seq: number) => `/api/admin/audio/${meeting.meetingId}/${seq}`;
  const chunk = chunks[current];
  const heardLine = heardAt === null ? -1 : lineAt(transcript, heardAt);

  const play = (index: number, offsetMs = 0) => {
    pendingSeek.current = offsetMs / 1000;
    if (index === current && audio.current) {
      audio.current.currentTime = offsetMs / 1000;
      pendingSeek.current = null;
      void audio.current.play().catch(() => {});
      return;
    }
    setCurrent(index);
  };

  const jumpTo = (iso: string) => {
    const at = Date.parse(iso);
    const index = chunkAt(chunks, at);
    if (index < 0) return;
    play(index, Math.max(0, at - Date.parse(chunks[index].startedAt)));
  };

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-6 px-gutter">
      <PageHeader
        back={{ href: "/admin", label: t("audioBack") }}
        title={meeting.title || t("audioUntitled", { date })}
        meta={
          <p className="max-w-[68ch] text-ink-2">
            {deleteDate ? t("audioPageIntro", { org: meeting.orgName, date, deleteDate }) : t("audioPageIntroLive", { org: meeting.orgName, date })}
          </p>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-start">
        <Panel title={t("audioPlayer")} titleId="audio-player" flush className="lg:sticky lg:top-6">
          <p className={`${panelIntroClass} text-sm text-ink-3`}>
            {t("audioTotal", { count: chunks.length, length: formatDuration(Math.round(meeting.audioMs / 1000), locale), size: formatMegabytes(meeting.bytes, tag) })}
          </p>
          <div className="px-6 pb-4">
            {/* One element; its source moves to the next part when a part ends. */}
            <audio
              ref={audio}
              key={chunk?.seq}
              src={chunk ? src(chunk.seq) : undefined}
              controls
              preload="metadata"
              autoPlay={pendingSeek.current !== null}
              className="w-full"
              aria-label={t("audioPart", { n: (chunk?.seq ?? 0) + 1 })}
              onLoadedMetadata={(e) => {
                if (pendingSeek.current !== null) {
                  e.currentTarget.currentTime = pendingSeek.current;
                  pendingSeek.current = null;
                  void e.currentTarget.play().catch(() => {});
                }
              }}
              onTimeUpdate={(e) => chunk && setHeardAt(Date.parse(chunk.startedAt) + e.currentTarget.currentTime * 1000)}
              onEnded={() => {
                if (current + 1 < chunks.length) play(current + 1);
              }}
            />
          </div>
          <ol aria-label={t("audioPlayer")} className="max-h-[50vh] overflow-y-auto border-t border-line">
            {chunks.map((c, i) => {
              const n = c.seq + 1;
              const active = i === current;
              return (
                <li key={c.seq} className={cn("flex items-center gap-3 border-t border-line px-6 py-2 first:border-t-0", active && "bg-sunk")}>
                  <button
                    type="button"
                    onClick={() => play(i)}
                    className={cn(buttonVariants({ variant: "ghost", size: "sm", iconOnly: true }), "press")}
                    aria-label={t("audioPlay", { n })}
                    aria-current={active ? "true" : undefined}
                  >
                    <IconPlay aria-hidden />
                  </button>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-sm font-medium">{t("audioPart", { n })}</span>
                    <span className="text-xs text-ink-3">
                      {t("audioPartMeta", { time: clock.format(new Date(c.startedAt)), length: formatDuration(Math.round(c.durationMs / 1000), locale) })}
                    </span>
                  </span>
                  <a
                    href={`${src(c.seq)}?ladda=1`}
                    download
                    className={cn(buttonVariants({ variant: "ghost", size: "sm", iconOnly: true }), "press")}
                    aria-label={t("audioDownload", { n })}
                  >
                    <IconDownload aria-hidden />
                  </a>
                </li>
              );
            })}
          </ol>
        </Panel>

        <Panel title={t("audioTranscript")} titleId="audio-transcript" flush>
          {transcript.length === 0 ? (
            <p className={`${panelIntroClass} text-sm text-ink-3`}>{t("audioTranscriptEmpty")}</p>
          ) : (
            <ol aria-labelledby="audio-transcript" className="pb-2">
              {transcript.map((line, i) => {
                const time = clock.format(new Date(line.at));
                return (
                  <li
                    key={`${line.at}-${i}`}
                    className={cn(
                      "flex gap-3 border-t border-line px-6 py-2 transition-colors duration-200 first:border-t-0 motion-reduce:transition-none",
                      i === heardLine && "bg-sunk",
                    )}
                    aria-current={i === heardLine ? "true" : undefined}
                  >
                    <button
                      type="button"
                      onClick={() => jumpTo(line.at)}
                      disabled={chunkAt(chunks, Date.parse(line.at)) < 0}
                      className="h-fit flex-none rounded-sm font-mono text-xs text-ink-3 tabular-nums hover:text-ink disabled:hover:text-ink-3"
                      aria-label={t("audioJump", { time })}
                    >
                      {time}
                    </button>
                    <span className="min-w-0 text-sm">
                      <span className="font-medium">{line.speaker}</span> <span className="text-ink-2">{line.text}</span>
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </Panel>
      </div>
    </div>
  );
}
