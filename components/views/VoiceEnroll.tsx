"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Banner } from "@/components/ui/Banner";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Check } from "@/components/ui/Field";
import { IconMic } from "@/components/ui/icons";
import { resumeWithin } from "@/lib/audio/capture";
import { rms } from "@/lib/audio/channels";
import { AUDIO_MIME } from "@/lib/audio/recorder";
import { ENROL_MAX_MS, ENROL_MIN_MS, TEST_MAX_MS, TEST_MIN_MS, VOICE_CONSENT_VERSION } from "@/lib/voice/consent";
import { initialPace, planSentence, splitWords, stepPace, wordIndex, type PaceState } from "@/lib/voice/pace";
import { cn } from "@/lib/utils";
import { useSectionSummary } from "./AccountSection";

// Konto → "Din röst" (Röster, 0081). States: none (consent + start), recording (four sentences, one
// at a time, large; the word being read lights up as the person reads, paced by the mic's loudness
// on this device only, lib/voice/pace.ts; a path of four dots fills), processing (pyannote makes the voiceprint), done
// ("Simon Says känner igen din röst", record again, delete), failed (why, try again). The recording
// goes to /api/voice/enrol and is never kept; only the voiceprint is, encrypted.

export type VoiceState = "none" | "recording" | "processing" | "done" | "failed";
type Failure = "mic" | "short" | "rate" | "busy" | "off" | "failed" | "offline";

const SENTENCES = ["s1", "s2", "s3", "s4"] as const;
const TEST_SENTENCE = ["testSentence"] as const;
type SentenceKey = (typeof SENTENCES)[number] | (typeof TEST_SENTENCE)[number];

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
  initialTest,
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
  /** The design gallery: a "Testa" moment to show (the app starts without one). */
  initialTest?: TestPhase;
}) {
  const t = useTranslations("account.voice");
  const format = useFormatter();
  const router = useRouter();
  const id = useId();
  const [state, setState] = useState<VoiceState>(initialState ?? (enrolledAt ? "done" : "none"));
  const [failure, setFailure] = useState<Failure | null>(initialFailure ?? null);
  const [consent, setConsent] = useState(initialState === "recording");
  const [since, setSince] = useState<string | null>(enrolledAt);
  /** How long the recording just made took: the finish moment plays only after one, never on a load. */
  const [took, setTook] = useState<number | null>(null);
  /** "Testa": offered right after an enrolment in this session, never on a page load. */
  const [test, setTest] = useState<TestPhase | null>(initialTest ?? null);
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
          setTook(ms);
          setTest("offer");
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
            {took !== null ? (
              // Just learned: a green tick pops in, draws itself, and one soft halo goes out.
              <span aria-hidden="true" className="relative mt-0.5 grid size-8 flex-none place-items-center">
                <span className="absolute inset-0 animate-voice-halo rounded-full bg-green-wash" />
                <span className="relative grid size-8 animate-tile-check place-items-center rounded-full bg-green text-on-green">
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
                    <path d="M5 12.5l4.5 4.5L19 7.5" strokeDasharray={24} className="animate-tile-draw" />
                  </svg>
                </span>
              </span>
            ) : (
              <span aria-hidden="true" className="mt-0.5 grid size-8 flex-none place-items-center rounded-full bg-green-wash text-green">
                <IconMic size={16} />
              </span>
            )}
            <div className="flex flex-col gap-1">
              <p className="font-medium">{t("enrolled")}</p>
              {took !== null && <p className="animate-panel-in text-sm font-medium text-green [animation-delay:200ms]">{t("took", { seconds: Math.round(took / 1000) })}</p>}
              {since && <p className="text-sm text-ink-3">{t("enrolledSince", { date: format.dateTime(new Date(since), { dateStyle: "long" }) })}</p>}
              <p className="max-w-[60ch] text-sm text-ink-2">{t("enrolledText")}</p>
            </div>
          </div>
          {test && test !== "skipped" && (
            <SelfTest
              phase={test}
              setPhase={setTest}
              preview={initialTest !== undefined}
              recordAgain={() => {
                setConsent(false);
                setFailure(null);
                setTook(null);
                setTest(null);
                setState("none");
              }}
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {/* A test that missed offers "Spela in igen" itself: never two of them. */}
            {!(test && typeof test === "object" && "outcome" in test && test.outcome !== "match") && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  setConsent(false);
                  setFailure(null);
                  setTook(null);
                  setTest(null);
                  setState("none");
                }}
              >
                {t("again")}
              </Button>
            )}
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
          <VoiceOrb waiting size="sm" />
          <div className="flex flex-col">
            <p className="font-medium">{t("processing")}</p>
            <p className="text-sm text-ink-3">{t("processingText")}</p>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {deleted && state === "none" && <Banner tone="success">{t("deleted")}</Banner>}
          <div className="flex items-center gap-4">
            <ReadAloudPicture />
            <p className="max-w-[68ch] text-ink-2">{t("intro")}</p>
          </div>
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

type TestPhase = "offer" | "recording" | "checking" | "skipped" | { outcome: "match" | "near" | "miss"; confidence: number } | { error: "rate" | "failed" };

/**
 * "Testa", right after an enrolment: read one more short sentence and hear at once whether Simon
 * Says recognises you (pyannote, against your own voiceprint only: /api/voice/test). Optional,
 * one click to skip. The clip is never kept.
 */
function SelfTest({ phase, setPhase, recordAgain, preview }: { phase: TestPhase; setPhase: (p: TestPhase) => void; recordAgain: () => void; preview?: boolean }) {
  const t = useTranslations("account.voice");
  const run = useCallback(
    async (blob: Blob, ms: number) => {
      if (ms < TEST_MIN_MS) {
        setPhase("offer");
        return;
      }
      setPhase("checking");
      try {
        const res = await fetch("/api/voice/test", { method: "POST", headers: { "content-type": blob.type || "audio/webm" }, body: blob });
        const body = (await res.json().catch(() => ({}))) as { outcome?: string; confidence?: number; error?: string };
        if (res.ok && (body.outcome === "match" || body.outcome === "near" || body.outcome === "miss") && typeof body.confidence === "number") {
          setPhase({ outcome: body.outcome, confidence: body.confidence });
          return;
        }
        setPhase({ error: body.error === "rate" ? "rate" : "failed" });
      } catch {
        setPhase({ error: "failed" });
      }
    },
    [setPhase],
  );

  if (phase === "skipped") return null;
  if (phase === "recording") {
    return <Recorder keys={TEST_SENTENCE} maxMs={TEST_MAX_MS} minMs={TEST_MIN_MS} onDone={run} onCancel={() => setPhase("offer")} preview={preview} />;
  }
  const skip = (
    <Button variant="link" size="sm" onClick={() => setPhase("skipped")}>
      {t("testSkip")}
    </Button>
  );
  // Tinted, never framed: it sits in Konto's card.
  return (
    <div className="flex flex-col gap-3 rounded-xl bg-sunk/70 p-4 min-[40rem]:p-5">
      {phase === "offer" ? (
        <>
          <div className="flex items-center gap-3">
            <VoiceOrb waiting size="sm" />
            <div className="flex flex-col">
              <p className="font-medium">{t("testTitle")}</p>
              <p className="text-sm text-ink-2">{t("testText")}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" size="sm" icon={<IconMic size={14} />} onClick={() => setPhase("recording")}>
              {t("testStart")}
            </Button>
            {skip}
          </div>
        </>
      ) : phase === "checking" ? (
        <div className="flex items-center gap-3" role="status">
          <VoiceOrb waiting size="sm" />
          <p className="font-medium">{t("testChecking")}</p>
        </div>
      ) : "error" in phase ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm text-ink-2">{phase.error === "rate" ? t("testRate") : t("testFailed")}</p>
          {skip}
        </div>
      ) : (
        <TestResult outcome={phase.outcome} confidence={phase.confidence} recordAgain={recordAgain} skip={skip} />
      )}
    </div>
  );
}

/** The answer, with the same small moment as a finished sentence: a tick (or not), and a bar that fills. */
function TestResult({ outcome, confidence, recordAgain, skip }: { outcome: "match" | "near" | "miss"; confidence: number; recordAgain: () => void; skip: React.ReactNode }) {
  const t = useTranslations("account.voice");
  const [fill, setFill] = useState(0);
  useEffect(() => {
    const id = requestAnimationFrame(() => setFill(confidence));
    return () => cancelAnimationFrame(id);
  }, [confidence]);
  const match = outcome === "match";
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="relative grid size-10 flex-none place-items-center">
          {match && <span className="absolute inset-0 animate-voice-halo rounded-full bg-green-wash" />}
          <span className={cn("relative grid size-8 animate-tile-check place-items-center rounded-full", match ? "bg-green text-on-green" : "bg-ink/10 text-ink-2")}>
            {match ? (
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
                <path d="M5 12.5l4.5 4.5L19 7.5" strokeDasharray={24} className="animate-tile-draw" />
              </svg>
            ) : (
              <IconMic size={14} />
            )}
          </span>
        </span>
        <div className="flex min-w-0 flex-col">
          <p className="animate-panel-in font-medium text-balance">{match ? `${t("testMatch")} ✓` : outcome === "near" ? t("testNear") : t("testMiss")}</p>
          <p className="text-sm text-ink-2 tabular-nums">{t("testSure", { pct: confidence })}</p>
        </div>
      </div>
      <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-line">
        <div
          className={cn("h-full rounded-full transition-[width] duration-700 ease-out", match ? "bg-green" : outcome === "near" ? "bg-amber" : "bg-ink-3")}
          style={{ width: `${fill}%` }}
        />
      </div>
      {!match && (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" size="sm" onClick={recordAgain}>
            {t("again")}
          </Button>
          {skip}
        </div>
      )}
    </div>
  );
}

/**
 * A small picture for the start: a voice (soft bars) and the four sentences it reads (dots).
 * Drawn, tinted, never framed (it sits in Konto's card). Decorative.
 */
function ReadAloudPicture() {
  const bars = [10, 18, 26, 16, 22, 12, 8];
  return (
    <svg aria-hidden="true" viewBox="0 0 72 56" className="h-14 w-[4.5rem] flex-none">
      <rect width="72" height="56" rx="14" className="fill-sunk" />
      {bars.map((h, i) => (
        <rect key={i} x={13 + i * 7} y={24 - h / 2} width="4" height={h} rx="2" className={i === 2 || i === 4 ? "fill-blue" : "fill-ink-3/50"} />
      ))}
      {[0, 1, 2, 3].map((i) => (
        <circle key={i} cx={24 + i * 8} cy={45} r={2.5} className={i === 0 ? "fill-green" : "fill-rail"} />
      ))}
    </svg>
  );
}

/**
 * The voice orb: soft filled circles that swell with the mic's level (`--lvl`, 0–1, written by the
 * recorder straight to the style, never through React). Reduced motion: no movement, the halos
 * brighten with the level instead. Decorative: hidden from assistive tech.
 */
function VoiceOrb({ orbRef, waiting, size = "md" }: { orbRef?: React.Ref<HTMLSpanElement>; waiting?: boolean; size?: "md" | "sm" }) {
  return (
    <span
      ref={orbRef}
      aria-hidden="true"
      className={cn("relative grid flex-none place-items-center", size === "md" ? "size-14" : "size-10")}
      style={{ "--lvl": 0 } as React.CSSProperties}
    >
      <span
        className={cn(
          "absolute inset-0 rounded-full bg-blue/10 transition-[scale,opacity] duration-150 ease-out motion-safe:[scale:calc(0.78+var(--lvl)*0.5)] motion-reduce:[opacity:calc(0.4+var(--lvl)*0.6)]",
          waiting && "motion-safe:animate-voice-breathe",
        )}
      />
      <span className="absolute inset-[18%] rounded-full bg-blue/15 transition-[scale,opacity] duration-100 ease-out motion-safe:[scale:calc(0.9+var(--lvl)*0.35)] motion-reduce:[opacity:calc(0.5+var(--lvl)*0.5)]" />
      <span className={cn("relative grid place-items-center rounded-full bg-ink text-on-ink", size === "md" ? "size-8" : "size-6")}>
        <IconMic size={size === "md" ? 16 : 13} />
      </span>
    </span>
  );
}

/** The path of the four sentences: a dot each, joined; a finished one turns green and ticks. */
function SentencePath({ total, active, className }: { total: number; active: number; className?: string }) {
  return (
    <span aria-hidden="true" className={cn("flex flex-none items-center", className)}>
      {Array.from({ length: total }, (_, i) => (
        <span key={i} className="flex items-center">
          {i > 0 && (
            <span className="h-0.5 w-3 overflow-hidden rounded-full bg-line min-[40rem]:w-5">
              <span className={cn("block h-full bg-green transition-[translate] duration-300 ease-out", i <= active ? "translate-x-0" : "-translate-x-full")} />
            </span>
          )}
          <span className="grid size-5 place-items-center">
            {i < active ? (
              <span className="grid size-5 animate-tile-check place-items-center rounded-full bg-green text-on-green">
                <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5 12.5l4.5 4.5L19 7.5" strokeDasharray={24} className="animate-tile-draw" />
                </svg>
              </span>
            ) : i === active ? (
              <span className="grid size-5 place-items-center rounded-full bg-ink/10">
                <span className="size-2.5 rounded-full bg-ink" />
              </span>
            ) : (
              <span className="size-2 rounded-full bg-rail" />
            )}
          </span>
        </span>
      ))}
    </span>
  );
}

/** A sentence, word by word: read words settle, the word being read pops, the rest wait. */
function Words({ text, at, state }: { text: string; at: number; state: "read" | "active" | "next" }) {
  const words = splitWords(text);
  return words.map((w, j) => {
    const look = state === "read" || (state === "active" && j < at) ? "read" : state === "active" && j === at ? "now" : "next";
    return (
      <Fragment key={j}>
        {j > 0 && " "}
        <span
          data-word={look}
          className={cn(
            "inline-block origin-bottom transition-colors duration-200 ease-out",
            look === "read" ? "text-ink" : look === "now" ? "animate-word-pop text-blue" : "text-ink-3",
          )}
        >
          {w}
        </span>
      </Fragment>
    );
  });
}

type Cheer = "cheer1" | "cheer2" | "cheer3" | "cheerDone";
const CHEERS: Cheer[] = ["cheer1", "cheer2", "cheer3", "cheerDone"];

/**
 * The recording: asks for the mic, shows the sentences one at a time and lights the word being
 * read (lib/voice/pace.ts: from the mic's loudness only, on this device), stops by itself once
 * all four are read, or at the latest at 28 s.
 */
function Recorder({
  onDone,
  onCancel,
  preview,
  keys = SENTENCES,
  maxMs = ENROL_MAX_MS,
  minMs = ENROL_MIN_MS,
}: {
  onDone: (blob: Blob, ms: number) => void;
  onCancel: () => void;
  preview?: boolean;
  /** The sentences to read: the four of the enrolment, or the one of "Testa". */
  keys?: readonly SentenceKey[];
  maxMs?: number;
  minMs?: number;
}) {
  const t = useTranslations("account.voice");
  const texts = useMemo(() => keys.map((k) => t(k)), [keys, t]);
  const plans = useMemo(() => texts.map(planSentence), [texts]);
  // The gallery shows a moment mid-sentence: the second sentence, its seventh word.
  const [view, setView] = useState(() => (preview ? { sentence: 1, word: 6, heard: true } : { sentence: 0, word: 0, heard: false }));
  const [cheer, setCheer] = useState<Cheer | null>(null);
  const [elapsed, setElapsed] = useState(preview ? 9000 : 0);
  const [micError, setMicError] = useState(false);
  const rec = useRef<{ mr: MediaRecorder; stream: MediaStream; parts: Blob[]; started: number; cancelled: boolean; ctx: AudioContext | null } | null>(null);
  const pace = useRef<PaceState>(initialPace());
  const allReadAt = useRef<number | null>(null);
  const orb = useRef<HTMLSpanElement>(null);
  // The whole time (28 s, or 10 s for the test): the words follow the voice, not the clock, and
  // reading the last sentence ends the recording anyway.
  const total = maxMs;

  const stop = useCallback((cancel = false) => {
    const r = rec.current;
    if (!r) return;
    r.cancelled = cancel;
    if (r.mr.state !== "inactive") r.mr.stop();
    for (const tr of r.stream.getTracks()) tr.stop();
    if (r.ctx && r.ctx.state !== "closed") void r.ctx.close().catch(() => {});
  }, []);

  useEffect(() => {
    if (preview) {
      orb.current?.style.setProperty("--lvl", "0.45");
      return;
    }
    let disposed = false;
    let frame = 0;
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
      const r = { mr, stream, parts: [] as Blob[], started: Date.now(), cancelled: false, ctx: null as AudioContext | null };
      rec.current = r;
      mr.ondataavailable = (e) => e.data.size && r.parts.push(e.data);
      mr.onstop = () => {
        if (r.cancelled || disposed) return;
        onDone(new Blob(r.parts, { type: type.split(";")[0] }), Date.now() - r.started);
      };
      mr.start();

      // The level, on this device only: an analyser on the same stream, never connected to the
      // speakers and never sent anywhere. Without one (no Web Audio, or it will not start), the
      // words move at the reading pace by the clock, pausing a beat at each sentence's end.
      let analyser: AnalyserNode | null = null;
      let mode: "pending" | "mic" | "clock" = "pending";
      try {
        const ctx = new AudioContext();
        r.ctx = ctx;
        analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(analyser);
        void resumeWithin(ctx, 2000).then((ok) => {
          mode = ok ? "mic" : "clock";
        });
      } catch {
        mode = "clock";
      }
      const buf = new Float32Array(analyser?.fftSize ?? 0);
      let last = performance.now();
      let lvl = 0;
      const tick = (now: number) => {
        if (disposed) return;
        const dt = now - last;
        last = now;
        const p = pace.current;
        let level = 0;
        if (mode === "mic" && analyser) {
          analyser.getFloatTimeDomainData(buf);
          level = rms(buf);
          // The orb: quick to rise, slow to fall, like a meter.
          const target = Math.min(1, level * 7);
          lvl += (target - lvl) * (target > lvl ? 0.45 : 0.12);
          orb.current?.style.setProperty("--lvl", lvl.toFixed(3));
        } else if (mode === "clock") {
          const plan = plans[p.sentence];
          level = plan && p.progress < plan.total ? 1 : 0;
        }
        const next = stepPace(p, plans, { level, dt });
        pace.current = next;
        if (next !== p) {
          const word = wordIndex(next, plans);
          setView((v) => (v.sentence === next.sentence && v.word === word && v.heard === next.heard ? v : { sentence: next.sentence, word, heard: next.heard }));
          if (next.sentence > p.sentence) {
            setCheer(next.sentence >= plans.length ? "cheerDone" : (CHEERS[p.sentence] ?? null));
            if (next.sentence >= plans.length) allReadAt.current = Date.now();
          }
        }
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    })();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      stop(true);
    };
  }, [onDone, plans, preview, stop]);

  // A cheer shows for a moment, then the hint is back (the last one stays until the end).
  useEffect(() => {
    if (!cheer || cheer === "cheerDone") return;
    const id = setTimeout(() => setCheer(null), 1800);
    return () => clearTimeout(id);
  }, [cheer]);

  // The clock: the recording stops by itself shortly after the fourth sentence is read (once it is
  // long enough to learn from), and at the latest at the end of the time.
  useEffect(() => {
    if (preview || micError) return;
    const timer = setInterval(() => {
      const r = rec.current;
      if (!r) return;
      const ms = Date.now() - r.started;
      setElapsed(ms);
      const readAt = allReadAt.current;
      if (ms >= total || (readAt !== null && Date.now() - readAt >= 900 && ms >= minMs)) stop();
    }, 200);
    return () => clearInterval(timer);
  }, [micError, minMs, preview, stop, total]);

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
  const active = Math.min(view.sentence, texts.length - 1);
  const allRead = view.sentence >= texts.length;
  /** The last seconds: say so, as the time bar used to. */
  const endingSoon = !preview && !allRead && elapsed > 0 && total - elapsed <= 5000;
  return (
    <div className="flex flex-col gap-4">
      {/* The stage: tinted, never framed (it sits in Konto's card). */}
      <div className="flex flex-col gap-5 rounded-xl bg-sunk/70 p-4 min-[40rem]:gap-6 min-[40rem]:p-6">
        <div className="flex items-center gap-3 min-[40rem]:gap-4">
          <VoiceOrb orbRef={orb} waiting={!view.heard} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm">
            <span className="flex items-center gap-2 font-medium whitespace-nowrap text-ink">
              <span aria-hidden="true" className="size-2 flex-none rounded-full bg-red motion-safe:animate-pulse" />
              <span>
                {t("recording")} · 0:{String(seconds).padStart(2, "0")}
              </span>
            </span>
            <span aria-hidden="true" className="grid h-5 text-ink-3">
              <span key={cheer ?? (endingSoon ? "ending" : view.heard ? "reading" : "idle")} className={cn("truncate [grid-area:1/1]", cheer && "animate-notice-in font-medium text-green")}>
                {cheer ? t(cheer) : endingSoon ? t("hintEnding") : view.heard ? t("hintReading") : t("hintIdle")}
              </span>
            </span>
          </div>
          {texts.length > 1 && <SentencePath total={texts.length} active={allRead ? texts.length : active} className="hidden min-[40rem]:flex" />}
        </div>
        {/* All four in one grid cell: the box is as tall as the longest, so nothing moves. */}
        <ol className="grid" aria-label={t("readAloud")}>
          {texts.map((text, i) => {
            const state = allRead || i < active ? "read" : i === active ? "active" : "next";
            const shown = i === active;
            return (
              <li
                key={keys[i]}
                aria-current={shown && !allRead ? "step" : undefined}
                className={cn(
                  "text-xl leading-snug font-medium text-balance [grid-area:1/1] min-[40rem]:text-2xl",
                  "transition-[opacity,translate,visibility] duration-300 ease-out",
                  shown ? "visible translate-y-0 opacity-100" : i < active ? "invisible -translate-y-3 opacity-0" : "invisible translate-y-3 opacity-0",
                )}
              >
                <span className="sr-only">{t("sentence", { n: i + 1, total: texts.length })}: </span>
                <Words text={text} at={view.heard ? view.word : -1} state={state} />
              </li>
            );
          })}
        </ol>
        {/* On a phone the path sits under the sentence, so the header keeps its one line. */}
        {texts.length > 1 && <SentencePath total={texts.length} active={allRead ? texts.length : active} className="min-[40rem]:hidden" />}
      </div>
      {/* For screen readers: the sentence, not every word (the root is a polite live region). */}
      <p className="sr-only">{allRead ? t("cheerDone") : t("sentence", { n: active + 1, total: texts.length })}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={elapsed < minMs} onClick={() => stop()}>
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
