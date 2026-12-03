"use client";

import type { EndedSummaryHint } from "@/lib/privat/ended";
import { useLocale, useTranslations } from "next-intl";

import { useMemo, useRef, useState, type ReactNode } from "react";
import { Banner } from "@/components/ui/Banner";
import { Button } from "@/components/ui/button";
import { IconArrowLeft, IconInfo, IconPause } from "@/components/ui/icons";
import { liveStatus, type LiveStatus } from "@/lib/ui/live-status";
import { cn } from "@/lib/utils";
import { tailText } from "@/lib/format";
import type { CaptureSource } from "@/lib/audio/call";
import { ConsentStep, type StartError } from "./ConsentStep";
import { DocLink } from "./DocLink";
import { LiveBanners } from "./LiveBanners";
import { LiveDialog, type LiveDialogHandle } from "./LiveDialog";
import { MeetingControls } from "./MeetingControls";
import { MeetingEnded } from "./MeetingEnded";
import { MeetingTimer } from "./MeetingTimer";
import { NameRound, type NameRoundEntry } from "./NameRound";
import { LiveTranscript, type ShownTurn } from "./LiveTranscript";
import { ResumeMeeting } from "./ResumeMeeting";
import { SpeakerList } from "./SpeakerList";
import { TasksPanel } from "./TasksPanel";
import { TipsPanel, type LiveTip } from "./TipsPanel";
import { LiveNotes } from "./LiveNotes";
import type { MeetingDocument } from "@/lib/document/model";
import type { EditResult, LineOp } from "@/lib/document/ops";
import type { DocumentPerson } from "@/components/document/MeetingDocument";
import type { EndStats, TaskAnswer, TaskView } from "@/lib/notes/tasks";
import type { EndAsk } from "./EndTasksDialog";
import { speakerKeys, speakerKeyString, type AssignResult, type ConnectionState, type LivePhase, type PersonOption, type Speaker, type SpeakerChoice, type SpeakerKey } from "./types";
import { speakerLabelText, speakerQuotes, toTurns, type HeardRun } from "@/lib/live/turns";

export interface LiveMeetingProps {
  /** Röster (0081): voice recognition is on. */
  voiceId?: boolean;
  /** A Privat recording (0045): Privat copy on the consent and ended screens; the summary's page. */
  privat?: { summaryHref: string | null; backLabel: string; endedHint?: EndedSummaryHint } | null;
  phase: LivePhase;
  orgName: string;
  /** Where "← Tillbaka" leads: the förening's page. */
  orgHref: string;
  /** The meeting's page in the app, linked from the ended screen (förening meetings). */
  meetingHref?: string | null;
  /** Doc title, e.g. "Styrelsemöte, 24 nov". */
  title: string;
  shareTranscript: boolean;
  /** ISO start time (for resume and ended states). */
  startedAt?: string;
  elapsedMs: number;
  docUrl: string | null;
  lastUpdatedAt?: string | null;
  /** Whole minutes since `lastUpdatedAt` (the caller ticks it): "Uppdaterat för 2 min sedan". */
  updatedMinutesAgo?: number | null;
  partialText: string;
  partialSpeaker?: string | null;
  /** The diarized runs heard so far, oldest first: the transcript's turns and the voices' quotes. */
  heard?: HeardRun[];
  /** Notes writes failing: "usage_limit" (the AI service's monthly limit) or "failing" (other). */
  notesFailure?: "usage_limit" | "failing" | null;
  connection: ConnectionState;
  /** The page's first connection (not a reconnect): "Ansluter…". */
  firstConnect?: boolean;
  docPaused?: boolean;
  /** 0070: paused because the förening's Drive account needs renewing: no "Logga in igen". */
  docPausedForening?: boolean;
  staleMinutes?: number | null;
  minutesLeft?: number | null;
  /** The cap behind `minutesLeft` or an automatic stop (heartbeat reason / refusal). */
  limitReason?: string | null;
  /** In phase "error": the stream's error kind and refusal code. */
  streamError?: string | null;
  refusal?: string | null;
  /** Members the Doc couldn't be shared with at start (null: unknown). */
  shareFailed?: number | null;
  /** After Avsluta: lines still waiting for the net. */
  pendingRuns?: number;
  /** After Avsluta: POST /end failed. */
  endFailed?: boolean;
  onRetryEnd?: () => void;
  /** After Avsluta while signed out: lines that need a new sign-in (null: not the case). */
  signedOutUnsent?: number | null;
  onEndWithoutUnsent?: () => void;
  /** While reconnecting: seconds until the next attempt. */
  retryInSeconds?: number | null;
  speakers: Speaker[];
  people: PersonOption[];
  nameRound: NameRoundEntry[];
  startError?: StartError;
  /** Replaces the start error's default explanation (e.g. the server's Swedish message). */
  startErrorText?: string | null;
  /** Consent step mic check: input level 0–1 while it runs (see ConsentStep). */
  micLevel?: number | null;
  onMicCheck?: () => void;
  /** Consent step: the consent was unticked, let go of the mic. */
  onMicCheckStop?: () => void;
  /** /design: "Inställningar för mötet" open. */
  settingsOpen?: boolean;
  /** Consent step: the agenda step (AgendaStep) and its state; see ConsentStep. */
  agenda?: ReactNode;
  agendaConfirmed?: boolean;
  agendaDoc?: { transcriptInDoc: boolean } | null;
  onNewDocInstead?: () => void;
  /** Consent step: the calendar event it was started from (todo #14). */
  eventTitle?: string | null;
  /** Consent step: "Var hålls mötet?" and the video-call steps; see ConsentStep. */
  source?: CaptureSource;
  onSourceChange?: (s: CaptureSource) => void;
  foretag?: boolean;
  /** Consent step, a förening only: the growth loop's per-meeting toggle (0067); see ConsentStep. */
  inviteGuests?: { on: boolean; onChange: (on: boolean) => void };
  callSetup?: ReactNode;
  callReady?: boolean;
  callHint?: string;
  /** Resume: the meeting is a video call (the share picker opens again). */
  resumeCall?: boolean;
  /** A control request is in flight. */
  busy?: boolean;
  autoStopped?: boolean;
  onStart: () => void;
  onPause: () => void;
  onResume: () => void;
  onStop: (answers?: TaskAnswer[], stats?: EndStats) => void;
  /** The Avsluta answers arrived after the meeting had already ended elsewhere: not saved. */
  answersLost?: boolean;
  /** "Tips från Claude" (private, the starter only); undefined: no panel. */
  tips?: { on: boolean; onToggle: (on: boolean) => void; tips: LiveTip[]; onDismiss: (id: string) => void };
  /** This meeting's tasks ("Uppgifter"); undefined: not loaded yet (no panel). */
  tasks?: TaskView[];
  /**
   * The meeting's document (every meeting, Privat too; with a Doc it links to it): the surface's
   * main content. Absent: the Doc card (the meeting isn't known yet). `doc` undefined: not read yet.
   * `onEdit`: the viewer may edit it line by line (members).
   */
  liveNotes?: { doc: MeetingDocument | undefined; people?: DocumentPerson[]; onEdit?: (op: LineOp) => Promise<EditResult>; untickable?: string[]; initialEditing?: string };
  /** "Skriv inte i protokollet": no Doc for this meeting, said on the notes. */
  protocolUntouched?: boolean;
  /** Avsluta asks about these first (the förening requires Vem, När, Klart när). */
  askTasks?: () => Promise<EndAsk>;
  onReLogin: () => void;
  /** A paused Doc: Google's Drive consent again (sign-in no longer brings Drive back). */
  onReconnectDrive?: () => void;
  onAssignSpeaker: (speaker: SpeakerKey, choice: SpeakerChoice) => void | Promise<AssignResult>;
  /** "Inte samma person": take one label back out of a merged speaker entry. */
  onSeparateSpeaker?: (part: SpeakerKey) => void;
  /** "Stämmer inte" on a voice heard on an entry's lines. */
  onVoiceOffSpeaker?: (speaker: SpeakerKey, off: boolean) => void;
  onNameRoundDone: () => void;
  onNameRoundSkip?: () => void;
  /** "Klar" was pressed and the names are being read. */
  nameRoundBusy?: boolean;
  onResumeMeeting: () => void;
  /** Resume screen: another tab is recording the meeting right now ("Ta över här"). */
  connectedElsewhere?: boolean;
  /** Resume screen: a Testmöte the server is playing back (no "Ta över här"). */
  testPlayback?: boolean;
  /** Resume screen: the meeting is still live (not abandoned). */
  resumeLive?: boolean;
  onEndUnfinished?: () => void;
  onRetry: () => void;
  /** Leave the page (after confirming while running). Defaults to navigating to `orgHref`. */
  onLeave?: () => void;
  /** /design: the whole transcript open. */
  transcriptOpen?: boolean;
  /** Something stuck that `liveStatus` doesn't cover (no mic sound, posts failing, signed out). */
  notice?: LiveNotice | null;
}

export interface LiveNotice {
  /** `info`: good to know, nothing is wrong (a quiet line, never a warning). */
  tone: "info" | "warning" | "danger";
  title: string;
  text: string;
  action?: { label: string; onClick: () => void };
}

/**
 * The whole live page as one presentational component: every phase and warning is a prop.
 * Task 7 owns the state machine (LiveStream, heartbeat, timers) and passes it in. The page is
 * full-screen focus mode: no app navigation, only "← Tillbaka".
 */
export function LiveMeeting(p: LiveMeetingProps) {
  const locale = useLocale();
  const leave = p.onLeave ?? (() => window.location.assign(p.orgHref));
  const heard = p.heard;
  const turns = useMemo(() => shownTurns(heard ?? [], p.speakers), [heard, p.speakers]);
  const quotes = useMemo(() => speakerQuotes(heard ?? []), [heard]);
  /** A turn's "Talare 2" was pressed: the speaker list shows that voice and focuses its name field. */
  const [focusRequest, setFocusRequest] = useState<{ key: string; n: number } | null>(null);

  if (p.phase === "consent" || p.phase === "starting") {
    return (
      <div className="mx-auto flex w-full max-w-[36rem] flex-col gap-6 px-gutter pt-[clamp(1.5rem,8vh,5rem)] pb-12">
        <BackLink href={p.orgHref} label={p.orgName} />
        <ConsentStep
          orgName={p.orgName}
          shareTranscript={p.shareTranscript}
          onStart={p.onStart}
          starting={p.phase === "starting"}
          error={p.startError}
          errorText={p.startErrorText}
          micLevel={p.micLevel}
          onMicCheck={p.onMicCheck}
          onMicCheckStop={p.onMicCheckStop}
          settingsOpen={p.settingsOpen}
          agenda={p.agenda}
          agendaConfirmed={p.agendaConfirmed}
          agendaDoc={p.agendaDoc}
          onNewDocInstead={p.onNewDocInstead}
          eventTitle={p.eventTitle}
          privat={Boolean(p.privat)}
          source={p.source}
          onSourceChange={p.onSourceChange}
          foretag={p.foretag}
          voiceId={p.voiceId}
          callSetup={p.callSetup}
          callReady={p.callReady}
          callHint={p.callHint}
          inviteGuests={p.inviteGuests}
        />
        <PrivacyNote />
      </div>
    );
  }

  if (p.phase === "resume") {
    return (
      <div className="mx-auto flex w-full max-w-[36rem] flex-col gap-6 px-gutter pt-[clamp(1.5rem,8vh,5rem)] pb-12">
        <BackLink href={p.orgHref} label={p.orgName} />
        <ResumeMeeting
          startedAt={p.startedAt ?? new Date().toISOString()}
          orgName={p.orgName}
          onResume={p.onResumeMeeting}
          connectedElsewhere={p.connectedElsewhere}
          live={p.resumeLive ?? true}
          onEnd={p.onEndUnfinished}
          resuming={p.busy}
          error={p.startError}
          errorText={p.startErrorText}
          callHint={p.resumeCall}
          testPlayback={p.testPlayback}
          docUrl={p.docUrl}
        />
      </div>
    );
  }

  if (p.phase === "ended") {
    return (
      <div className="mx-auto flex w-full max-w-[36rem] flex-col gap-6 px-gutter pt-[clamp(1.5rem,8vh,5rem)] pb-12">
        <MeetingEnded
          answersLost={p.answersLost}
          docUrl={p.docUrl}
          durationSeconds={p.elapsedMs / 1000}
          orgHref={p.orgHref}
          meetingHref={p.meetingHref}
          autoStopped={p.autoStopped}
          stopReason={p.limitReason}
          shareFailed={p.privat ? null : p.shareFailed}
          privat={p.privat}
        />
      </div>
    );
  }

  const status = liveStatus(p, locale);
  const ending = status.kind === "ending";
  const nameRound = p.phase === "name-round";
  // Real problems only (recording stopped, mic or connection lost, signed out, the time cap) get
  // a tinted alert, inside the surface: no ring there (no box in a box). Information (where the
  // Doc is, the audio is kept 90 days) is a quiet line under it, never a warning.
  const alert = p.notice && !ending && p.notice.tone !== "info" ? p.notice : null;
  const info = p.notice && !ending && p.notice.tone === "info" ? p.notice : null;
  const alerts = status.banners.length > 0 || alert;

  return (
    <div className="mx-auto flex w-full max-w-page flex-col gap-4 px-gutter pt-6 pb-12" data-status={status.kind}>
      <BackLink href={p.orgHref} label={p.orgName} confirm={!ending} onLeave={leave} listening={status.kind === "live" || status.kind === "reconnecting"} privat={Boolean(p.privat)} />
      {/* One calm surface: status and controls on top, the notes and tasks as the content. */}
      <section
        data-card
        aria-label={p.title}
        className={cn(
          "flex flex-col rounded-lg bg-surface shadow-panel transition-[background-color,box-shadow] duration-200 ease-out",
          // Paused (and stopped): the whole surface goes flat, visible even in peripheral vision.
          status.kind === "paused" && "shadow-[0_0_0_1px_var(--rail)]",
          status.kind === "error" && "shadow-[0_0_0_1px_var(--red)]",
        )}
      >
        <header
          className={cn(
            "grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-6 rounded-t-lg px-6 py-4 transition-colors duration-200 ease-out max-[52rem]:grid-cols-[minmax(0,1fr)_auto] max-[52rem]:gap-4",
            (status.kind === "paused" || status.kind === "error") && "bg-sunk",
          )}
        >
          <div className="flex min-w-0 flex-col items-start gap-2">
            <StatusHeadline status={status} />
            <div className="flex max-w-full min-w-0 flex-col">
              <h1 className="truncate text-base">{p.title}</h1>
              <span className="text-sm text-ink-3">{p.orgName}</span>
            </div>
          </div>
          <MeetingTimer elapsedMs={p.elapsedMs} paused={status.kind !== "live"} size="md" />
          <MeetingControls
            status={ending ? "ending" : p.phase === "paused" ? "paused" : "live"}
            canPause={status.canPause}
            onPause={p.onPause}
            onResume={p.onResume}
            onStop={p.onStop}
            askTasks={p.askTasks}
            busy={p.busy}
            className="max-[52rem]:col-span-full"
          />
        </header>

        {alerts && (
          <div className="flex flex-col gap-2 border-t border-line px-6 py-4">
            <LiveBanners
              banners={status.banners}
              connection={p.connection}
              minutesLeft={p.minutesLeft}
              limitReason={p.limitReason}
              retryInSeconds={p.retryInSeconds}
              streamError={p.streamError}
              refusal={p.refusal}
              onReLogin={p.docPausedForening ? undefined : p.onReLogin}
              onReconnectDrive={p.docPausedForening ? undefined : p.onReconnectDrive}
              onRetry={p.onRetry}
              docPausedForening={p.docPausedForening}
            />
            {alert && (
              <Banner
                tone={alert.tone === "danger" ? "danger" : "warning"}
                title={alert.title}
                action={
                  alert.action && (
                    <Button variant="primary" onClick={alert.action.onClick}>
                      {alert.action.label}
                    </Button>
                  )
                }
              >
                {alert.text}
              </Banner>
            )}
          </div>
        )}

        {ending ? (
          <MeetingEnded
            embedded
            answersLost={p.answersLost}
            docUrl={p.docUrl}
            durationSeconds={p.elapsedMs / 1000}
            orgHref={p.orgHref}
            finalizing
            autoStopped={p.autoStopped}
            stopReason={p.limitReason}
            shareFailed={p.privat ? null : p.shareFailed}
            privat={p.privat}
            pendingRuns={p.pendingRuns}
            endFailed={p.endFailed}
            onRetryEnd={p.onRetryEnd}
            signedOutUnsent={p.signedOutUnsent}
            onReLogin={p.onReLogin}
            onEndWithoutUnsent={p.onEndWithoutUnsent}
            focusOnMount
          />
        ) : (
          <>
            <div
              className={cn(
                "grid grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)] items-stretch border-t border-line max-[52rem]:grid-cols-[minmax(0,1fr)]",
                nameRound && "grid-cols-[minmax(0,1fr)]",
              )}
            >
              <div className="flex min-w-0 flex-col">
                {nameRound && <NameRound bare entries={p.nameRound} onDone={p.onNameRoundDone} onSkip={p.onNameRoundSkip} busy={p.nameRoundBusy} />}
                {p.liveNotes ? (
                  <LiveNotes
                    bare
                    doc={p.liveNotes.doc}
                    people={p.liveNotes.people}
                    untickable={p.liveNotes.untickable}
                    onEdit={p.liveNotes.onEdit}
                    initialEditing={p.liveNotes.initialEditing}
                    docUrl={p.docUrl}
                    untouched={p.protocolUntouched}
                    lastUpdatedAt={p.lastUpdatedAt}
                    updatedMinutesAgo={p.updatedMinutesAgo}
                    health={status.doc}
                    pausedForening={p.docPausedForening}
                    failure={p.notesFailure}
                  />
                ) : (
                  <DocLink
                    bare
                    url={p.docUrl}
                    title={p.title}
                    lastUpdatedAt={p.lastUpdatedAt}
                    updatedMinutesAgo={p.updatedMinutesAgo}
                    health={status.doc}
                    pausedForening={p.docPausedForening}
                  />
                )}
              </div>
              {!nameRound && (
                <aside className="flex min-w-0 flex-col border-l border-line max-[52rem]:border-t max-[52rem]:border-l-0">
                  {p.tasks && <TasksPanel bare tasks={p.tasks} />}
                  {p.tips && (
                    <TipsPanel
                      divided={Boolean(p.tasks)}
                      on={p.tips.on}
                      onToggle={p.tips.onToggle}
                      tips={p.tips.tips}
                      onDismiss={p.tips.onDismiss}
                      paused={p.phase === "paused"}
                    />
                  )}
                  <SpeakerList
                    bare
                    divided={Boolean(p.tasks) || Boolean(p.tips)}
                    speakers={p.speakers}
                    people={p.people}
                    quotes={quotes}
                    onAssign={p.onAssignSpeaker}
                    onSeparate={p.onSeparateSpeaker}
                    onVoiceOff={p.onVoiceOffSpeaker}
                    focusRequest={focusRequest}
                  />
                </aside>
              )}
            </div>
            {/* The document first: who said what is a slim strip at the bottom, the whole text a tap away. */}
            <LiveTranscript
              turns={turns}
              partial={p.partialText}
              mode={status.partial}
              level={p.micLevel}
              defaultOpen={p.transcriptOpen}
              onNameSpeaker={nameRound ? undefined : (key) => setFocusRequest((r) => ({ key, n: (r?.n ?? 0) + 1 }))}
            />
          </>
        )}
      </section>
      <InfoLine notice={info} />
    </div>
  );
}

/**
 * The transcript's turns as shown: each voice by its confirmed name, else "Anna?" (a guess) or its
 * label ("Talare 2"), so naming a voice renames all its lines at once (the list is the truth).
 */
/** A turn shows at most this many characters, its newest ones. */
const TURN_MAX_CHARS = 280;

export function shownTurns(heard: HeardRun[], speakers: Speaker[]): ShownTurn[] {
  // Every key an entry stands for (a later session's label of the same person, after Pausa).
  const byKey = new Map<string, Speaker>();
  for (const s of speakers) for (const k of speakerKeys(s)) byKey.set(speakerKeyString(k), s);
  // A voice the list hasn't got yet: the next meeting-wide number, never a session's own "Talare 1".
  let next = Math.max(0, ...speakers.map((s) => Number(/(\d+)$/.exec(s.label)?.[1] ?? 0)));
  const provisional = new Map<string, string>();
  return toTurns(heard).map((turn) => {
    const raw = speakerKeyString({ elSessionId: turn.elSessionId, speakerLabel: turn.speaker });
    const speaker = byKey.get(raw);
    const key = speaker ? speakerKeyString(speaker) : raw;
    const named = Boolean(speaker?.displayName) && !speaker?.needsConfirm;
    let label = speaker?.label ?? provisional.get(raw);
    if (!label) {
      label = turn.speaker === "unknown" ? speakerLabelText("unknown", 0) : speakerLabelText(turn.speaker, ++next);
      provisional.set(raw, label);
    }
    const who = speaker?.displayName ? `${speaker.displayName}${speaker.needsConfirm ? "?" : ""}` : label;
    // A long monologue shows its newest words (real turns run to 2000+ characters): the window stays calm.
    return { key: turn.key, speakerKey: key, who, named, nameable: Boolean(speaker), text: tailText(turn.text, TURN_MAX_CHARS), ...(turn.corrected ? { corrected: true } : {}) };
  });
}

/**
 * The quiet line under the surface: what is good to know, never a warning. Where the notes are
 * written, that the audio is kept 90 days, and an informational notice (the Doc landed in your Drive,
 * members to share with by hand), each small and muted, dismissable where it asks nothing.
 */
function InfoLine({ notice }: { notice: LiveNotice | null }) {
  const t = useTranslations("live.meeting");
  return (
    <div className="flex flex-col items-center gap-2 px-2 text-center text-sm text-ink-3">
      {notice && (
        <p role="status" className="max-w-[44rem] text-pretty">
          <IconInfo size={14} aria-hidden="true" className="mr-1.5 inline-block align-[-0.15em]" />
          <span className="font-medium text-ink-2">{notice.title}.</span> {notice.text}
          {notice.action && (
            <>
              {" "}
              <button
                type="button"
                onClick={notice.action.onClick}
                className="-my-3 inline-flex min-h-11 items-center rounded-md px-2 align-middle font-semibold text-ink-2 underline-offset-2 transition-colors duration-120 hover:bg-sunk hover:text-ink active:scale-[0.98] motion-reduce:active:scale-100"
              >
                {notice.action.label}
              </button>
            </>
          )}
        </p>
      )}
      <p>{t.rich("privacy", { link: (chunks) => <a href="/integritet">{chunks}</a> })}</p>
    </div>
  );
}

/** The header's headline: is it recording? Readable from across the table. */
function StatusHeadline({ status }: { status: LiveStatus }) {
  return (
    <p
      className={cn(
        "flex flex-wrap items-center gap-x-3 text-xl leading-[1.15] font-semibold tracking-[-0.03em] max-[30rem]:text-lg",
        status.tone === "live" && "text-red",
        status.tone === "paused" && "text-ink",
        status.tone === "waiting" && "text-ink-2",
        status.tone === "alert" && "text-red",
      )}
      role="status"
    >
      <span className="inline-flex items-center gap-3 whitespace-nowrap">
        {status.tone === "paused" && <IconPause size={20} aria-hidden="true" />}
        <span>{status.label}</span>
      </span>
      {status.detail && <span className="text-base font-medium tracking-normal text-ink-2 max-[30rem]:basis-full max-[30rem]:text-sm">— {status.detail}</span>}
    </p>
  );
}

/** "← Tillbaka". While the meeting runs it asks first, since leaving stops the listening. */
function BackLink({
  href,
  label,
  confirm,
  onLeave,
  listening,
  privat,
}: {
  href: string;
  label: string;
  confirm?: boolean;
  onLeave?: () => void;
  /** Sound is (meant to be) going out right now: leaving stops it. */
  listening?: boolean;
  /** Privat (0045): "continue it from Privat", not from the förening's page. */
  privat?: boolean;
}) {
  const t = useTranslations("live.meeting");
  const tp = useTranslations("privat.live");
  const dialog = useRef<LiveDialogHandle>(null);
  return (
    <>
      <a
        className="-mt-3 -mb-2 -ml-2 inline-flex min-h-11 items-center gap-2 self-start rounded-md px-2 text-sm font-semibold text-ink-2 no-underline hover:bg-sunk hover:text-ink hover:no-underline"
        href={href}
        onClick={(event) => {
          if (!confirm) return;
          event.preventDefault();
          dialog.current?.showModal();
        }}
      >
        <IconArrowLeft size={18} aria-hidden="true" />
        <span className="sr-only">{t("backTo")}</span>
        {label}
      </a>
      {confirm && (
        <LiveDialog
          ref={dialog}
          id="leave"
          title={listening ? t("leaveLive") : t("leaveNotEnded")}
          stayLabel={t("stay")}
          confirmLabel={t("leave")}
          confirmVariant="secondary"
          stayVariant="primary"
          onConfirm={() => onLeave?.()}
        >
          {privat ? (listening ? tp("leaveLiveText") : tp("leaveText")) : listening ? t("leaveLiveText") : t("leaveText")}
        </LiveDialog>
      )}
    </>
  );
}

function PrivacyNote() {
  const t = useTranslations("live.meeting");
  return (
    <p className="mt-4 text-center text-sm text-ink-3">{t.rich("privacy", { link: (chunks) => <a href="/integritet">{chunks}</a> })}</p>
  );
}
