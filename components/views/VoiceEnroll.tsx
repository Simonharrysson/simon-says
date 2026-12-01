"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Banner } from "@/components/ui/Banner";
import { Button, Spinner } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Check } from "@/components/ui/Field";
import { IconMic } from "@/components/ui/icons";
import { AUDIO_MIME } from "@/lib/audio/recorder";
import { ENROL_MAX_MS, ENROL_MIN_MS, VOICE_CONSENT_VERSION } from "@/lib/voice/consent";
import { cn } from "@/lib/utils";
import { useSectionSummary } from "./AccountSection";

// Konto → "Din röst" (Röster, 0081). States: none (consent + start), recording (four sentences, one
// at a time, large, with a calm progress bar), processing (pyannote makes the voiceprint), done
// ("Simon Says känner igen din röst", record again, delete), failed (why, try again). The recording
// goes to /api/voice/enrol and is never kept; only the voiceprint is, encrypted.

export type VoiceState = "none" | "recording" | "processing" | "done" | "failed";
type Failure = "mic" | "short" | "rate" | "busy" | "off" | "failed" | "offline";

const SENTENCES = ["s1", "s2", "s3", "s4"] as const;
/** Reading time of a sentence: about 70 ms a character, at least 3.5 s. */
const readMs = (text: string) => Math.max(3500, text.length * 70);

/** A MediaRecorder type this browser can make: WebM/Opus, else MP4 (Safari). */
function recorderType(): string | null {
  const MR = (globalThis as { MediaRecorder?: typeof MediaRecorder }).MediaRecorder;
  if (!MR || typeof MR.isTypeSupported !== "function") return null;
  if (MR.isTypeSupported(AUDIO_MIME)) return AUDIO_MIME;
  if (MR.isTypeSupported("audio/mp4")) return "audio/mp4";
  return null;
}

export function VoiceEnroll({
  enrolledAt,
  loadFailed,
  deleteVoice,
  initialState,
  initialFailure,
  deleted,
  deleteFailed,
}: {
  /** When the voice was added; null: not added. */
  enrolledAt: string | null;
  /** The state could not be read. */
  loadFailed?: boolean;
  /** "Ta bort min röst" (server action). */
  deleteVoice: (form: FormData) => void | Promise<void>;
  /** The design gallery shows each state; the app starts from the stored one. */
  initialState?: VoiceState;
  initialFailure?: Failure;
  /** Just deleted (?rost=borttagen): say so. */
  deleted?: boolean;
  /** The last delete failed (?fel=rost). */
  deleteFailed?: boolean;
}) {
  const t = useTranslations("account.voice");
  const format = useFormatter();
  const router = useRouter();
  const id = useId();
  const [state, setState] = useState<VoiceState>(initialState ?? (enrolledAt ? "done" : "none"));
  const [failure, setFailure] = useState<Failure | null>(initialFailure ?? null);
  const [consent, setConsent] = useState(initialState === "recording");
  const [since, setSince] = useState<string | null>(enrolledAt);
  const [supported, setSupported] = useState(true);
  useEffect(() => setSupported(recorderType() !== null || initialState !== undefined), [initialState]);
  useEffect(() => {
    // A delete (server action + refresh) or another tab: follow the stored state.
    if (initialState) return;
    setSince(enrolledAt);
    setState((s) => (s === "recording" || s === "processing" ? s : enrolledAt ? "done" : s === "done" ? "none" : s));
  }, [enrolledAt, initialState]);
  useSectionSummary(state === "done" ? t("summaryOn") : t("summaryOff"), state === "done");

  const finish = useCallback(
    async (blob: Blob, ms: number) => {
      if (ms < ENROL_MIN_MS) {
        setFailure("short");
        setState("failed");
        return;
      }
      setState("processing");
      try {
        const res = await fetch("/api/voice/enrol", {
          method: "POST",
          headers: { "content-type": blob.type || "audio/webm", "x-voice-consent": VOICE_CONSENT_VERSION },
          body: blob,
        });
        const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (res.ok && body.ok) {
          setSince(new Date().toISOString());
          setFailure(null);
          setState("done");
          router.refresh();
          return;
        }
        const known: Failure[] = ["rate", "busy", "off"];
        setFailure(known.includes(body.error as Failure) ? (body.error as Failure) : "failed");
      } catch {
        setFailure("offline");
      }
      setState("failed");
    },
    [router],
  );

  if (loadFailed) {
    return (
      <Banner tone="warning" live={false}>
        {t("errors.load")}
      </Banner>
    );
  }

  return (
    <div className="flex flex-col gap-5" aria-live="polite">
      {state === "done" ? (
        <div className="flex flex-col gap-4">
          {deleteFailed && <Banner tone="danger">{t("errors.deleteFailed")}</Banner>}
          <div className="flex items-start gap-3">
            <span aria-hidden="true" className="mt-0.5 grid size-8 flex-none place-items-center rounded-full bg-green-wash text-green">
              <IconMic size={16} />
            </span>
            <div className="flex flex-col gap-1">
              <p className="font-medium">{t("enrolled")}</p>
              {since && <p className="text-sm text-ink-3">{t("enrolledSince", { date: format.dateTime(new Date(since), { dateStyle: "long" }) })}</p>}
              <p className="max-w-[60ch] text-sm text-ink-2">{t("enrolledText")}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setConsent(false);
                setFailure(null);
                setState("none");
              }}
            >
              {t("again")}
            </Button>
            <ConfirmAction
              action={deleteVoice}
              hidden={{}}
              trigger={t("delete")}
              title={t("deleteTitle")}
              description={t("deleteText")}
              confirmLabel={t("delete")}
              pendingLabel={t("deleting")}
            />
          </div>
        </div>
      ) : state === "recording" ? (
        <Recorder onDone={finish} onCancel={() => setState(since ? "done" : "none")} preview={initialState === "recording"} />
      ) : state === "processing" ? (
        <div className="flex min-h-24 items-center gap-3" role="status">
          <Spinner className="size-5 text-ink-2" />
          <div className="flex flex-col">
            <p className="font-medium">{t("processing")}</p>
            <p className="text-sm text-ink-3">{t("processingText")}</p>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {deleted && state === "none" && <Banner tone="success">{t("deleted")}</Banner>}
          <p className="max-w-[68ch] text-ink-2">{t("intro")}</p>
          {state === "failed" && failure && (
            <Banner tone={failure === "busy" || failure === "off" ? "warning" : "danger"}>{t(`errors.${failure}`)}</Banner>
          )}
          {!supported ? (
            <Banner tone="warning" live={false}>
              {t("unsupported")}
            </Banner>
          ) : (
            <>
              <Check id={`${id}-consent`} title={t("consentTitle")} checked={consent} onCheckedChange={(v) => setConsent(v === true)}>
                {t.rich("consentText", { link: (chunks) => <a href="/trygghet">{chunks}</a> })}
              </Check>
              <div>
                <Button
                  variant="primary"
                  icon={<IconMic size={16} />}
                  disabled={!consent}
                  onClick={() => {
                    setFailure(null);
                    setState("recording");
                  }}
                >
                  {state === "failed" ? t("retry") : t("start")}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** The recording: asks for the mic, shows the sentences one at a time, stops by itself at 28 s. */
function Recorder({ onDone, onCancel, preview }: { onDone: (blob: Blob, ms: number) => void; onCancel: () => void; preview?: boolean }) {
  const t = useTranslations("account.voice");
  const texts = useMemo(() => SENTENCES.map((k) => t(k)), [t]);
  const [active, setActive] = useState(0);
  const [elapsed, setElapsed] = useState(preview ? 9000 : 0);
  const [micError, setMicError] = useState(false);
  const rec = useRef<{ mr: MediaRecorder; stream: MediaStream; parts: Blob[]; started: number; cancelled: boolean } | null>(null);
  const total = Math.min(ENROL_MAX_MS, texts.reduce((a, s) => a + readMs(s), 0) + 1500);

  const stop = useCallback((cancel = false) => {
    const r = rec.current;
    if (!r) return;
    r.cancelled = cancel;
    if (r.mr.state !== "inactive") r.mr.stop();
    for (const tr of r.stream.getTracks()) tr.stop();
  }, []);

  useEffect(() => {
    if (preview) {
      setActive(1);
      return;
    }
    let disposed = false;
    const type = recorderType();
    (async () => {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
      } catch {
        if (!disposed) setMicError(true);
        return;
      }
      if (disposed || !type) {
        for (const tr of stream.getTracks()) tr.stop();
        return;
      }
      const mr = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 32_000 });
      const r = { mr, stream, parts: [] as Blob[], started: Date.now(), cancelled: false };
      rec.current = r;
      mr.ondataavailable = (e) => e.data.size && r.parts.push(e.data);
      mr.onstop = () => {
        if (r.cancelled || disposed) return;
        onDone(new Blob(r.parts, { type: type.split(";")[0] }), Date.now() - r.started);
      };
      mr.start();
    })();
    return () => {
      disposed = true;
      stop(true);
    };
  }, [onDone, preview, stop]);

  // The clock: sentences move on by reading time; the recording stops by itself at the end.
  useEffect(() => {
    if (preview || micError) return;
    const timer = setInterval(() => {
      const r = rec.current;
      if (!r) return;
      const ms = Date.now() - r.started;
      setElapsed(ms);
      let acc = 0;
      let i = 0;
      for (; i < texts.length - 1; i++) {
        acc += readMs(texts[i]);
        if (ms < acc) break;
      }
      setActive((a) => Math.max(a, i));
      if (ms >= total) stop();
    }, 200);
    return () => clearInterval(timer);
  }, [micError, preview, stop, texts, total]);

  if (micError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <Banner tone="danger">{t("errors.mic")}</Banner>
        <Button variant="secondary" size="sm" onClick={onCancel}>
          {t("cancel")}
        </Button>
      </div>
    );
  }

  const seconds = Math.floor(elapsed / 1000);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-3 text-sm text-ink-3">
        <span className="flex items-center gap-2">
          <span aria-hidden="true" className="size-2 rounded-full bg-red motion-safe:animate-pulse" />
          <span>
            {t("recording")} · 0:{String(seconds).padStart(2, "0")}
          </span>
        </span>
        <span>{t("readAloud")}</span>
      </div>
      <ol className="flex flex-col gap-3" aria-label={t("readAloud")}>
        {texts.map((text, i) => (
          <li
            key={SENTENCES[i]}
            aria-current={i === active ? "step" : undefined}
            className={cn(
              // One size for all: the active sentence stands out by colour and weight, so nothing
              // below it moves while the person reads.
              "text-lg leading-snug text-balance transition-[color,opacity] duration-300 ease-out motion-reduce:transition-none min-[40rem]:text-xl",
              i === active ? "font-semibold text-ink" : i < active ? "text-ink-3 opacity-60" : "text-ink-3",
            )}
          >
            <span className="sr-only">{t("sentence", { n: i + 1, total: texts.length })}: </span>
            {text}
          </li>
        ))}
      </ol>
      <div className="h-1 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={Math.min(elapsed, total)} aria-label={t("recording")}>
        <div
          className="h-full rounded-full bg-ink transition-[width] duration-200 ease-linear motion-reduce:transition-none"
          style={{ width: `${Math.min(100, (elapsed / total) * 100)}%` }}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={elapsed < ENROL_MIN_MS} onClick={() => stop()}>
          {t("finish")}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            stop(true);
            onCancel();
          }}
        >
          {t("cancel")}
        </Button>
      </div>
    </div>
  );
}
