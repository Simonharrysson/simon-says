"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Banner } from "@/components/ui/Banner";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { Check } from "@/components/ui/Field";
import { IconMic } from "@/components/ui/icons";
import { MIC_CONSTRAINTS, resumeWithin } from "@/lib/audio/capture";
import { rms } from "@/lib/audio/channels";
import { AUDIO_MIME } from "@/lib/audio/recorder";
import { pcm16ToBase64, resampleTo16kPcm16, TARGET_RATE } from "@/lib/audio/resample";
import { parseEvent } from "@/lib/elevenlabs/events";
import { canFinish, initialActivity, readingMs, shouldStop, stallEnoughVoice, stepActivity, type Activity } from "@/lib/voice/activity";
import { recordingToWav } from "@/lib/voice/browser-wav";
import { ENROL_MAX_MS, ENROL_MIN_MS, ENROL_MIN_VOICED_MS, TEST_MAX_MS, TEST_MIN_MS, TEST_MIN_VOICED_MS, VOICE_CONSENT_VERSION } from "@/lib/voice/consent";
import { followHeard, followNext, followPause, initialFollow, makeScript, splitWords, type FollowState } from "@/lib/voice/follow";
import { followTokens, type FollowTokens } from "@/lib/voice/follow-token";
import { enrolOutcome, mayResend, offlineView, splitConsentLink, testFailure, type EnrolFailure, type ServerConsent, type TestFailure } from "@/lib/voice/refusal";
import { holdPageLoad } from "@/lib/ui/deployment";
import { cn } from "@/lib/utils";
import { useSectionSummary } from "./AccountSection";

// Konto → "Din röst" (Röster, 0081/0106). States: none (consent + start; "record again" when the
// stored voiceprint is from the earlier model), recording (four sentences, one at a time, large;
// each word lights up as it is heard, from a live transcript that is used only to follow along and
// never stored, lib/voice/follow.ts; a path of four dots fills), processing (our own server makes
// the voiceprint), done ("Simon Says känner igen din röst", record again, delete), failed (why, try
// again), reconsent (the consent text changed since the page was built: the new text, a new tick,
// and the same reading is sent again; lib/voice/refusal.ts). The recording is decoded here and goes
// to /api/voice/enrol as 16 kHz WAV; the page holds it only until it is saved, refused for good or
// thrown away, and only the voiceprint is kept, encrypted. Too little voice is refused before
// anything is sent.

export type VoiceState = "none" | "recording" | "processing" | "done" | "failed" | "reconsent";
type Failure = "mic" | EnrolFailure;

/** The message key of each failure (account.voice.errors.*). */
const FAILURE_KEY = {
  mic: "mic",
  short: "short",
  rate: "rate",
  off: "off",
  failed: "failed",
  offline: "offline",
  bad_audio: "badAudio",
  signed_out: "signedOut",
} as const satisfies Record<Failure, string>;

/** The message of each "Testa" failure (account.voice.*). */
const TEST_FAILURE_KEY = {
  rate: "testRate",
  failed: "testFailed",
  off: "testOff",
  no_voice: "testNoVoice",
  bad_audio: "testBadAudio",
  offline: "testOffline",
  signed_out: "testSignedOut",
} as const satisfies Record<TestFailure, string>;

const SENTENCES = ["s1", "s2", "s3", "s4"] as const;
const TEST_SENTENCES = ["test1", "test2", "test3"] as const;
type SentenceKey = (typeof SENTENCES)[number] | (typeof TEST_SENTENCES)[number];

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
  stale,
  loadFailed,
  deleteVoice,
  initialState,
  initialFailure,
  deleted,
  deleteFailed,
  initialTest,
  previewBySentence,
  initialConsent,
}: {
  /** When the voice was added; null: not added. */
  enrolledAt: string | null;
  /** A voiceprint from the earlier model is stored: it matches nothing, record again. */
  stale?: boolean;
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
  /** The design gallery: the recording, sentence by sentence (no live transcript). */
  previewBySentence?: boolean;
  /** The design gallery: the changed consent to show in "reconsent". */
  initialConsent?: ServerConsent;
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
  /** The live transcript's token, asked for as soon as the person shows they are about to read. */
  const [tokens] = useState(() => followTokens());
  /** The changed consent the server sent (state "reconsent"): its text is what is agreed to. */
  const [newConsent, setNewConsent] = useState<ServerConsent | null>(initialConsent ?? null);
  /**
   * The reading as sent (16 kHz WAV), held while it may still be sent again (a changed consent, no
   * connection), so nobody has to read twice. Dropped once saved, refused for good, or thrown away.
   */
  const held = useRef<{ wav: Blob; ms: number; version: string } | null>(null);
  /** No connection, the reading held: "Skicka igen" sends it as it was. */
  const [resendable, setResendable] = useState(false);
  useEffect(() => setSupported(recorderType() !== null || initialState !== undefined), [initialState]);
  useEffect(() => {
    // A delete (server action + refresh) or another tab: follow the stored state.
    if (initialState) return;
    setSince(enrolledAt);
    setState((s) => (s === "recording" || s === "processing" || s === "reconsent" ? s : enrolledAt ? "done" : s === "done" ? "none" : s));
  }, [enrolledAt, initialState]);
  useSectionSummary(state === "done" ? t("summaryOn") : t("summaryOff"), state === "done");
  // A reading being sent, or waiting to be sent again: a new deploy never turns a navigation into
  // a full page load that would drop it (lib/ui/deployment.ts).
  const holding = !initialState && (state === "processing" || state === "reconsent" || (state === "failed" && resendable));
  useEffect(() => (holding ? holdPageLoad() : undefined), [holding]);

  /** Sends the held reading with the consent version agreed to, and shows what came of it. */
  const send = useCallback(
    async (version: string) => {
      const reading = held.current;
      if (!reading) return;
      reading.version = version;
      setResendable(false);
      setFailure(null);
      setState("processing");
      let status: number | null = null;
      let body: unknown = null;
      try {
        const res = await fetch("/api/voice/enrol", {
          method: "POST",
          headers: { "content-type": "audio/wav", "x-voice-consent": version },
          body: reading.wav,
        });
        status = res.status;
        body = await res.json().catch(() => null);
      } catch {
        /* no connection: status stays null */
      }
      const outcome = enrolOutcome(status, body);
      if (outcome.kind === "ok") {
        held.current = null;
        setNewConsent(null);
        setSince(new Date().toISOString());
        setTook(reading.ms);
        setTest("offer");
        setFailure(null);
        setState("done");
        router.refresh();
        return;
      }
      if (outcome.kind === "consent") {
        // Never agreed for the person: the new text, unticked, and the same reading waits.
        setConsent(false);
        setNewConsent(outcome.consent);
        setFailure(null);
        setState("reconsent");
        return;
      }
      // Only a lost connection keeps the reading to send again; anything else means reading again.
      if (outcome.failure === "offline" && offlineView(version, VOICE_CONSENT_VERSION) === "reconsent") {
        // Agreed to the server's newer text: it stays on screen, with "Skicka igen" there.
        setFailure("offline");
        setState("reconsent");
        return;
      }
      if (outcome.failure !== "offline") held.current = null;
      setResendable(outcome.failure === "offline");
      setFailure(outcome.failure);
      setState("failed");
    },
    [router],
  );

  const finish = useCallback(
    async (blob: Blob, ms: number, voicedMs: number | null) => {
      held.current = null;
      setResendable(false);
      // Too short, or too little voice in it (too quiet, or not read): say so, send nothing.
      if (ms < ENROL_MIN_MS || (voicedMs !== null && voicedMs < ENROL_MIN_VOICED_MS)) {
        setFailure("short");
        setState("failed");
        return;
      }
      setState("processing");
      try {
        held.current = { wav: await recordingToWav(blob), ms, version: VOICE_CONSENT_VERSION };
      } catch {
        setFailure("failed");
        setState("failed");
        return;
      }
      await send(VOICE_CONSENT_VERSION);
    },
    [send],
  );

  /** Back to the start, the held reading thrown away. */
  const startOver = useCallback(() => {
    held.current = null;
    setResendable(false);
    setNewConsent(null);
    setConsent(false);
    setFailure(null);
    setTook(null);
    setTest(null);
    setState("none");
  }, []);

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
              tokens={tokens}
              preview={initialTest !== undefined}
              recordAgain={startOver}
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {/* A test that missed offers "Spela in igen" itself: never two of them. */}
            {!(test && typeof test === "object" && "outcome" in test && test.outcome !== "match" && test.outcome !== "short") && (
              <Button
                variant="secondary"
                size="sm"
                onClick={startOver}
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
        <Recorder
          onDone={finish}
          tokens={tokens}
          onCancel={() => setState(since ? "done" : "none")}
          preview={initialState === "recording"}
          previewMode={previewBySentence ? "sentences" : "words"}
        />
      ) : state === "reconsent" && newConsent ? (
        <Reconsent
          consent={newConsent}
          checked={consent}
          setChecked={setConsent}
          id={`${id}-reconsent`}
          offline={failure === "offline"}
          onSave={() => void send(newConsent.version)}
          onDiscard={() => {
            startOver();
            if (since) setState("done");
          }}
        />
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
          {stale && !deleted && state === "none" && (
            <Banner tone="info" live={false}>
              {t("stale")}
            </Banner>
          )}
          <div className="flex items-center gap-4">
            <ReadAloudPicture />
            <p className="max-w-[68ch] text-ink-2">{t("intro")}</p>
          </div>
          {state === "failed" && failure && (
            <Banner
              tone={failure === "off" ? "warning" : "danger"}
              action={
                failure === "offline" && resendable ? (
                  // Only with the box below ticked: unticked, nothing is sent.
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!(held.current && mayResend(consent, held.current.version, VOICE_CONSENT_VERSION))}
                    onClick={() => held.current && mayResend(consent, held.current.version, VOICE_CONSENT_VERSION) && void send(held.current.version)}
                  >
                    {t("resend")}
                  </Button>
                ) : undefined
              }
            >
              {t(`errors.${FAILURE_KEY[failure]}`)}
            </Banner>
          )}
          {!supported ? (
            <Banner tone="warning" live={false}>
              {t("unsupported")}
            </Banner>
          ) : (
            <>
              <Check
                id={`${id}-consent`}
                title={t("consentTitle")}
                checked={consent}
                onCheckedChange={(v) => {
                  setConsent(v === true);
                  // About to read: the live transcript's token, so the words light up from the first one.
                  if (v === true) tokens.prefetch();
                }}
              >
                {t.rich("consentText", {
                  // A new tab: leaving would drop a reading that waits to be sent again.
                  link: (chunks) => (
                    <a href="/trygghet" target="_blank" rel="noopener">
                      {chunks}
                    </a>
                  ),
                })}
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
              {stale && !deleted && (
                <div>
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
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The consent text changed since this page was built (a deploy while it was open): the server's
 * new text, unticked, and the reading just made waits to be sent with it. Nothing is sent until
 * the new text is ticked; thrown away, nothing is kept.
 */
function Reconsent({
  consent,
  checked,
  setChecked,
  id,
  offline,
  onSave,
  onDiscard,
}: {
  consent: ServerConsent;
  checked: boolean;
  setChecked: (v: boolean) => void;
  id: string;
  /** The last send found no connection: say so; the button sends the same reading again. */
  offline?: boolean;
  onSave: () => void;
  onDiscard: () => void;
}) {
  const t = useTranslations("account.voice");
  const { before, link, after } = splitConsentLink(consent.text);
  return (
    <div className="flex animate-panel-in flex-col gap-4">
      {offline ? (
        <Banner tone="danger">{t("errors.offline")}</Banner>
      ) : (
        <Banner tone="info" title={t("consentChanged")}>
          {t("consentChangedText")}
        </Banner>
      )}
      <Check id={id} title={consent.title} checked={checked} onCheckedChange={(v) => setChecked(v === true)}>
        {before}
        {/* A new tab: leaving would drop the reading that waits for this tick. */}
        {link !== null && (
          <a href="/trygghet" target="_blank" rel="noopener">
            {link}
          </a>
        )}
        {after}
      </Check>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={!checked} onClick={onSave}>
          {offline ? t("resend") : t("consentSave")}
        </Button>
        <Button variant="ghost" onClick={onDiscard}>
          {t("consentDiscard")}
        </Button>
      </div>
    </div>
  );
}

type TestPhase =
  | "offer"
  | "recording"
  | "checking"
  | "skipped"
  | { outcome: "match" | "near" | "miss"; confidence: number }
  /** Too little speech to say anything: no score, read it again. */
  | { outcome: "short" }
  | { error: TestFailure };

/**
 * "Testa", right after an enrolment: read one more short sentence and hear at once whether Simon
 * Says recognises you (our own server, against your own voiceprint only: /api/voice/test). Three
 * short sentences, ~12 s; too little speech is "short", never a score. Optional, one click to skip.
 * The clip is never kept.
 */
function SelfTest({
  phase,
  setPhase,
  recordAgain,
  preview,
  tokens,
}: {
  phase: TestPhase;
  setPhase: (p: TestPhase) => void;
  recordAgain: () => void;
  preview?: boolean;
  tokens?: FollowTokens;
}) {
  const t = useTranslations("account.voice");
  const run = useCallback(
    async (blob: Blob, ms: number, voicedMs: number | null) => {
      // Too little voice to say anything: nothing sent, no score.
      if (ms < TEST_MIN_MS || (voicedMs !== null && voicedMs < TEST_MIN_VOICED_MS)) {
        setPhase({ outcome: "short" });
        return;
      }
      setPhase("checking");
      let wav: Blob;
      try {
        wav = await recordingToWav(blob);
      } catch {
        setPhase({ error: "failed" });
        return;
      }
      try {
        const res = await fetch("/api/voice/test", { method: "POST", headers: { "content-type": "audio/wav" }, body: wav });
        const body = (await res.json().catch(() => ({}))) as { outcome?: string; confidence?: number; error?: string };
        if (res.ok && body.outcome === "short") {
          setPhase({ outcome: "short" });
          return;
        }
        if (res.ok && (body.outcome === "match" || body.outcome === "near" || body.outcome === "miss") && typeof body.confidence === "number") {
          setPhase({ outcome: body.outcome, confidence: body.confidence });
          return;
        }
        setPhase({ error: testFailure(res.status, body) });
      } catch {
        setPhase({ error: "offline" });
      }
    },
    [setPhase],
  );

  if (phase === "skipped") return null;
  if (phase === "recording") {
    return <Recorder keys={TEST_SENTENCES} maxMs={TEST_MAX_MS} minMs={TEST_MIN_MS} minVoicedMs={TEST_MIN_VOICED_MS} onDone={run} onCancel={() => setPhase("offer")} preview={preview} tokens={tokens} />;
  }
  // Pointing at (or tabbing to) "Testa": the live transcript's token, ready by the press.
  const intent = preview ? {} : { onPointerEnter: () => tokens?.prefetch(), onFocus: () => tokens?.prefetch() };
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
            <Button variant="primary" size="sm" icon={<IconMic size={14} />} onClick={() => setPhase("recording")} {...intent}>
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
          <p className="text-sm text-ink-2">{t(TEST_FAILURE_KEY[phase.error])}</p>
          {phase.error === "no_voice" ? (
            <Button variant="secondary" size="sm" onClick={recordAgain}>
              {t("again")}
            </Button>
          ) : (
            skip
          )}
        </div>
      ) : phase.outcome === "short" ? (
        <div className="flex flex-col gap-3">
          <p className="animate-panel-in text-sm text-ink-2 text-pretty">{t("testShort")}</p>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" size="sm" icon={<IconMic size={14} />} onClick={() => setPhase("recording")} {...intent}>
              {t("testAgain")}
            </Button>
            {skip}
          </div>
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
          {!match && <p className="text-sm text-ink-3">{t("testBar")}</p>}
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

/**
 * A sentence, word by word: heard words settle, the last word heard pops, the rest wait. Sentence by
 * sentence (`whole`: no live transcript), the sentence being read is lit as one.
 */
function Words({ text, at, state, whole }: { text: string; at: number; state: "read" | "active" | "next"; whole?: boolean }) {
  const words = splitWords(text);
  return words.map((w, j) => {
    const look = state === "read" || (state === "active" && (whole || j < at)) ? "read" : state === "active" && j === at ? "now" : "next";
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

/** After `done` of `total` sentences: a word of encouragement. */
function cheerFor(done: number, total: number): Cheer {
  if (done >= total) return "cheerDone";
  if (done === total - 1) return "cheer3";
  return done * 2 === total ? "cheer2" : "cheer1";
}

/**
 * How the words are followed. "words": by the live transcript (lib/voice/follow.ts); "sentences":
 * without it (no token, an error, offline, or it hears nothing it knows), a sentence at a time, on
 * the voice's pauses or "Nästa"; "connecting": until the transcript answers.
 */
export type FollowMode = "connecting" | "words" | "sentences";

/** No transcript this long after asking (longer than the server's 10 s mint timeout): sentence by sentence. */
const CONNECT_MS = 12_000;
/** Audio held from the mic's first block until the transcript has connected, so no word is lost (100 ms blocks). */
const HOLD_BLOCKS = 120;
/** Following the words: this long without a new word heard, and "Nästa" shows too. */
const STALL_SHOW_MS = 4000;
/** Following the words: this much voice without a new word heard → sentence by sentence. */
const STUCK_VOICED_MS = 5000;
/** Sentence by sentence: done after this share of its reading time in voice, then a pause. */
const SENTENCE_SHARE = 0.6;
const SENTENCE_PAUSE_MS = 900;

/**
 * The recording: asks for the mic, shows the sentences one at a time and lights the words as they
 * are heard (the live transcript, lib/voice/follow.ts), stops by itself once all are read, or at
 * the latest at the end of the time. The recording itself is exactly what the mic gives
 * (MediaRecorder), untouched by the transcript.
 */
function Recorder({
  onDone,
  onCancel,
  preview,
  previewMode = "words",
  keys = SENTENCES,
  maxMs = ENROL_MAX_MS,
  minMs = ENROL_MIN_MS,
  minVoicedMs = ENROL_MIN_VOICED_MS,
  tokens,
}: {
  /** `voicedMs`: how much voice was heard; null when it could not be measured. */
  onDone: (blob: Blob, ms: number, voicedMs: number | null) => void;
  onCancel: () => void;
  preview?: boolean;
  /** The design gallery: which way the words are followed. */
  previewMode?: FollowMode;
  /** The sentences to read: the four of the enrolment, or the three of "Testa". */
  keys?: readonly SentenceKey[];
  maxMs?: number;
  minMs?: number;
  /** The voice it takes to finish ("Klar", the stop by itself): the bar the page refuses below. */
  minVoicedMs?: number;
  /** The live transcript's token, asked for ahead (lib/voice/follow-token.ts); without, asked for at the start. */
  tokens?: FollowTokens;
}) {
  const t = useTranslations("account.voice");
  const texts = useMemo(() => keys.map((k) => t(k)), [keys, t]);
  const script = useMemo(() => makeScript(texts), [texts]);
  const reading = useMemo(() => texts.map(readingMs), [texts]);
  // The gallery shows a moment mid-sentence: the second sentence, its seventh word.
  const [view, setView] = useState(() => (preview ? { sentence: 1, word: 6, heard: true } : { sentence: 0, word: -1, heard: false }));
  const [mode, setMode] = useState<FollowMode>(preview ? previewMode : "connecting");
  const [cheer, setCheer] = useState<Cheer | null>(null);
  const [elapsed, setElapsed] = useState(preview ? 9000 : 0);
  const [micError, setMicError] = useState(false);
  /** Long enough, with enough voice: "Klar" opens, and reading the last sentence ends it. */
  const [finishable, setFinishable] = useState(!!preview);
  /** Following the words, but none new for a while: "Nästa" shows too. */
  const [stalled, setStalled] = useState(false);
  const rec = useRef<{ mr: MediaRecorder; stream: MediaStream; parts: Blob[]; started: number; cancelled: boolean; ctx: AudioContext | null } | null>(null);
  const modeRef = useRef<FollowMode>("connecting");
  const follow = useRef<FollowState>(initialFollow());
  const activity = useRef<Activity>(initialActivity());
  /** The level came from the mic (Web Audio ran): the voice heard means something. */
  const measured = useRef(false);
  /** Voice heard (ms) when this sentence started, and when a word was last heard. */
  const sentenceFrom = useRef(0);
  const progressAt = useRef(0);
  /** When (ms clock) a word was last heard, or the sentence started. */
  const progressWall = useRef(0);
  const allReadAt = useRef<number | null>(null);
  const closeFollow = useRef<() => void>(() => {});
  /** The transcript has answered since the held audio was sent: until then no stall-advance (stallEnoughVoice). */
  const transcriptIn = useRef(false);
  const orb = useRef<HTMLSpanElement>(null);
  const total = maxMs;
  const n = texts.length;

  const stop = useCallback((cancel = false) => {
    closeFollow.current();
    const r = rec.current;
    if (!r) return;
    r.cancelled = cancel;
    if (r.mr.state !== "inactive") r.mr.stop();
    for (const tr of r.stream.getTracks()) tr.stop();
    if (r.ctx && r.ctx.state !== "closed") void r.ctx.close().catch(() => {});
  }, []);

  /** Move the cursor (and on to the next sentence, with a cheer). */
  const apply = useCallback(
    (next: FollowState) => {
      const prev = follow.current;
      if (next === prev) return;
      follow.current = next;
      if (next.word !== prev.word || next.sentence !== prev.sentence) {
        progressAt.current = activity.current.voicedMs;
        progressWall.current = Date.now();
        setStalled(false);
      }
      if (next.sentence !== prev.sentence) sentenceFrom.current = activity.current.voicedMs;
      setView((v) => (v.sentence === next.sentence && v.word === next.word ? v : { ...v, sentence: next.sentence, word: next.word }));
      if (next.sentence > prev.sentence) {
        setCheer(cheerFor(next.sentence, script.sentences.length));
        if (next.sentence >= script.sentences.length) allReadAt.current = Date.now();
      }
    },
    [script],
  );

  const toMode = useCallback((m: FollowMode) => {
    if (modeRef.current === m || modeRef.current === "sentences") return;
    modeRef.current = m;
    progressAt.current = activity.current.voicedMs;
    progressWall.current = Date.now();
    setMode(m);
  }, []);

  // While the mic is open, a new deploy never turns a click into a full page load (lib/ui/deployment.ts).
  useEffect(() => (preview ? undefined : holdPageLoad()), [preview]);

  useEffect(() => {
    if (preview) {
      orb.current?.style.setProperty("--lvl", "0.45");
      return;
    }
    let disposed = false;
    let frame = 0;
    const type = recorderType();
    // The live transcript gets its token while the mic opens, not after it.
    const live = openFollow();
    (async () => {
      let stream: MediaStream;
      try {
        // The meeting recorder's settings (raw room sound, levelled gain): the voiceprint is made
        // from the same kind of audio it is later matched against.
        stream = await navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
      } catch {
        live.close();
        if (!disposed) setMicError(true);
        return;
      }
      if (disposed || !type) {
        live.close();
        for (const tr of stream.getTracks()) tr.stop();
        return;
      }
      live.micOpen();
      const mr = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 32_000 });
      const r = { mr, stream, parts: [] as Blob[], started: Date.now(), cancelled: false, ctx: null as AudioContext | null };
      rec.current = r;
      mr.ondataavailable = (e) => e.data.size && r.parts.push(e.data);
      mr.onstop = () => {
        if (r.cancelled || disposed) return;
        onDone(new Blob(r.parts, { type: type.split(";")[0] }), Date.now() - r.started, measured.current ? activity.current.voicedMs : null);
      };
      mr.start();

      // The level (voice or quiet, never sent anywhere) from an analyser on the same stream, never
      // connected to the speakers. Without Web Audio the time stands in for the voice.
      let analyser: AnalyserNode | null = null;
      let source: MediaStreamAudioSourceNode | null = null;
      try {
        const ctx = new AudioContext();
        r.ctx = ctx;
        analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        source = ctx.createMediaStreamSource(stream);
        source.connect(analyser);
      } catch {
        /* no Web Audio: the time stands in for the voice */
      }
      // Running first: a suspended context would feed the transcript nothing.
      const running = r.ctx ? await resumeWithin(r.ctx, 2000) : false;
      if (disposed) return;
      const level: "mic" | "clock" = running ? "mic" : "clock";
      measured.current = running;
      if (running && r.ctx && source) void live.feed(r.ctx, source);
      else {
        live.close();
        toMode("sentences");
      }

      const buf = new Float32Array(analyser?.fftSize ?? 0);
      let last = performance.now();
      let lvl = 0;
      let heard = false;
      let stalledNow = false;
      const tick = (now: number) => {
        if (disposed) return;
        const dt = now - last;
        last = now;
        const s = follow.current.sentence;
        let rmsNow = 0;
        if (level === "mic" && analyser) {
          analyser.getFloatTimeDomainData(buf);
          rmsNow = rms(buf);
          // The orb: quick to rise, slow to fall, like a meter.
          const target = Math.min(1, rmsNow * 7);
          lvl += (target - lvl) * (target > lvl ? 0.45 : 0.12);
          orb.current?.style.setProperty("--lvl", lvl.toFixed(3));
        } else if (level === "clock") {
          rmsNow = s < n && activity.current.voicedMs - sentenceFrom.current < reading[s] ? 1 : 0;
        }
        const act = stepActivity(activity.current, { level: rmsNow, dt });
        activity.current = act;
        if (!heard && act.voicedMs > 0) {
          heard = true;
          setView((v) => ({ ...v, heard: true }));
        }
        if (s < n) {
          if (modeRef.current === "words") {
            const isStalled = act.voicedMs > sentenceFrom.current && Date.now() - progressWall.current > STALL_SHOW_MS;
            if (isStalled !== stalledNow) {
              stalledNow = isStalled;
              setStalled(isStalled);
            }
            const enoughVoice = stallEnoughVoice({ voicedMs: act.voicedMs - sentenceFrom.current, readingMs: reading[s], share: SENTENCE_SHARE, transcriptIn: transcriptIn.current });
            apply(followPause(follow.current, script, act.sinceVoice, enoughVoice));
            // Voice, but no word of it recognised for a while: follow sentence by sentence instead.
            if (follow.current.sentence === s && act.voicedMs - progressAt.current > STUCK_VOICED_MS) {
              closeFollow.current();
              toMode("sentences");
            }
          } else if (modeRef.current === "sentences" && act.voicedMs - sentenceFrom.current >= SENTENCE_SHARE * reading[s] && act.sinceVoice >= SENTENCE_PAUSE_MS) {
            apply(followNext(follow.current, script));
          }
        }
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    })();

    /**
     * The live transcript: a short ElevenLabs session of its own (/api/voice/follow), fed 16 kHz PCM
     * from the same mic. Its text is matched to the sentences here and dropped; nothing of it is
     * sent to us or kept. Anything that goes wrong: sentence by sentence.
     *
     * It starts at once, alongside the mic: the token (usually asked for ahead, FollowTokens), taken
     * and connected once the mic is open (a permission prompt must not eat the session's 35 s, and a
     * mic refused must not use up a token).
     * The mic's audio is held from its first block until the session has started, then sent all at
     * once, so the first words are heard even when they are read before the connection is up.
     */
    function openFollow() {
      let ws: WebSocket | null = null;
      let node: AudioWorkletNode | null = null;
      let open = false;
      let closed = false;
      const held: string[] = [];
      let micOpen = () => {};
      const mic = new Promise<void>((resolve) => (micOpen = resolve));
      let committed = "";
      let partial = "";
      const close = () => {
        closed = true;
        clearTimeout(timer);
        held.length = 0;
        if (node) {
          node.port.onmessage = null;
          node.disconnect();
          node = null;
        }
        const w = ws;
        ws = null;
        if (w && w.readyState <= WebSocket.OPEN) {
          try {
            w.close(1000, "done");
          } catch {
            /* closing already */
          }
        }
      };
      const giveUp = () => {
        close();
        if (!disposed) toMode("sentences");
      };
      // Read through a function: TypeScript would otherwise keep the narrowing across the awaits.
      const stopped = () => disposed || closed || modeRef.current === "sentences";
      closeFollow.current = close;
      // Counted from the mic's opening, as before: a permission prompt takes what it takes.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const send = (msg: string) => {
        if (open) {
          if (ws?.readyState === WebSocket.OPEN) ws.send(msg);
        } else if (held.length < HOLD_BLOCKS) held.push(msg);
      };

      void (async () => {
        // A task later: React's development double run (StrictMode) disposes the first run at once,
        // and that run must not use up the single-use token.
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (stopped()) return;
        // Asked for now (unless it already was), taken only once the mic is open: a mic refused or
        // a recording cancelled at the prompt leaves the token for the next try.
        const source = tokens ?? followTokens();
        source.prefetch();
        await mic;
        if (stopped()) return close();
        const grant = await source.take();
        if (stopped()) return close();
        if (!grant) return giveUp();
        const url = grant.wsUrl;
        let socket: WebSocket;
        try {
          socket = new WebSocket(`${url}${url.includes("?") ? "&" : "?"}token=${encodeURIComponent(grant.token)}`);
        } catch {
          return giveUp();
        }
        ws = socket;
        socket.onmessage = (e) => {
          if (ws !== socket) return;
          const ev = parseEvent(String(e.data));
          if (ev.kind === "started") {
            open = true;
            clearTimeout(timer);
            transcriptIn.current = false;
            for (const m of held.splice(0)) socket.send(m);
            toMode("words");
            return;
          }
          if (ev.kind === "error" || ev.kind === "session_end") return giveUp();
          if (ev.kind === "partial" || ev.kind === "committed") transcriptIn.current = true;
          if (ev.kind === "partial") partial = ev.text;
          else if (ev.kind === "committed") {
            committed = `${committed} ${ev.text}`.trim();
            partial = "";
          } else return;
          if (modeRef.current === "words") apply(followHeard(follow.current, script, `${committed} ${partial}`));
        };
        socket.onerror = () => ws === socket && giveUp();
        socket.onclose = () => ws === socket && follow.current.sentence < script.sentences.length && giveUp();
      })();

      return {
        close,
        micOpen: () => {
          timer = setTimeout(() => !open && giveUp(), CONNECT_MS);
          micOpen();
        },
        /** The mic, from the moment its context runs: held until the session starts, then sent as it comes. */
        async feed(ctx: AudioContext, source: MediaStreamAudioSourceNode) {
          try {
            await ctx.audioWorklet.addModule("/pcm-worklet.js");
            if (stopped()) return;
            const n = new AudioWorkletNode(ctx, "pcm-blocks", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1 });
            node = n;
            n.port.onmessage = (ev: MessageEvent<Float32Array>) =>
              send(JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: pcm16ToBase64(resampleTo16kPcm16(ev.data, ctx.sampleRate)), commit: false, sample_rate: TARGET_RATE }));
            // The worklet only runs while connected to the output; a zero gain keeps the room silent.
            const mute = ctx.createGain();
            mute.gain.value = 0;
            source.connect(n);
            n.connect(mute).connect(ctx.destination);
          } catch {
            giveUp();
          }
        },
      };
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      stop(true);
    };
  }, [apply, n, onDone, preview, reading, script, stop, toMode, tokens]);

  // A cheer shows for a moment, then the hint is back (the last one stays until the end).
  useEffect(() => {
    if (!cheer || cheer === "cheerDone") return;
    const id = setTimeout(() => setCheer(null), 1800);
    return () => clearTimeout(id);
  }, [cheer]);

  // The clock: the recording stops by itself shortly after the last sentence is read (once it is
  // long enough to learn from), and at the latest at the end of the time.
  useEffect(() => {
    if (preview || micError) return;
    const timer = setInterval(() => {
      const r = rec.current;
      if (!r) return;
      const ms = Date.now() - r.started;
      setElapsed(ms);
      const readAt = allReadAt.current;
      const gate = { elapsedMs: ms, minMs, minVoicedMs, voicedMs: measured.current ? activity.current.voicedMs : null };
      setFinishable(canFinish(gate));
      if (shouldStop({ ...gate, maxMs: total, allReadForMs: readAt === null ? null : Date.now() - readAt })) stop();
    }, 200);
    return () => clearInterval(timer);
  }, [micError, minMs, minVoicedMs, preview, stop, total]);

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
  const active = Math.min(view.sentence, n - 1);
  const allRead = view.sentence >= n;
  const bySentence = mode === "sentences";
  /** "Nästa": sentence by sentence always; following the words, once it has heard nothing new for a while. */
  const showNext = !allRead && (bySentence || stalled);
  /** All read, but not enough voice yet: it keeps listening. */
  const readAgain = allRead && !finishable && !preview;
  /** The last seconds: say so, as the time bar used to. */
  const endingSoon = !preview && !allRead && elapsed > 0 && total - elapsed <= 5000;
  const hint = readAgain ? t("hintReadAgain") : cheer ? t(cheer) : endingSoon ? t("hintEnding") : bySentence ? t("hintSentence") : view.heard ? t("hintReading") : t("hintIdle");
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
              <span key={readAgain ? "again" : (cheer ?? (endingSoon ? "ending" : bySentence ? "sentence" : view.heard ? "reading" : "idle"))} className={cn("truncate [grid-area:1/1]", cheer && !readAgain && "animate-notice-in font-medium text-green")}>
                {hint}
              </span>
            </span>
          </div>
          {n > 1 && <SentencePath total={n} active={allRead ? n : active} className="hidden min-[40rem]:flex" />}
        </div>
        {/* All in one grid cell: the box is as tall as the longest, so nothing moves. */}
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
                <span className="sr-only">{t("sentence", { n: i + 1, total: n })}: </span>
                <Words text={text} at={view.word} state={state} whole={bySentence} />
              </li>
            );
          })}
        </ol>
        {/* On a phone the path sits under the sentence, so the header keeps its one line. */}
        {n > 1 && <SentencePath total={n} active={allRead ? n : active} className="min-[40rem]:hidden" />}
      </div>
      {/* For screen readers: the sentence, not every word (the root is a polite live region). */}
      <p className="sr-only">{allRead ? t("cheerDone") : t("sentence", { n: active + 1, total: n })}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={!finishable} onClick={() => stop()}>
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
        {/* Sentence by sentence only; its place is kept either way, so nothing moves when it shows. */}
        <Button
          variant="secondary"
          className={cn(!showNext && "invisible")}
          aria-hidden={!showNext || undefined}
          tabIndex={showNext ? undefined : -1}
          onClick={() => apply(followNext(follow.current, script))}
        >
          {t("next")}
        </Button>
      </div>
    </div>
  );
}
