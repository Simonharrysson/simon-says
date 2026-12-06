"use client";

import type { EndedSummaryHint } from "@/lib/privat/ended";
import { useLocale, useTranslations } from "next-intl";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { MicCapture } from "@/lib/audio/capture";
import { tabAudioSupport, type CaptureSource, type TabAudioSupport } from "@/lib/audio/call";
import { CallCapture, type CallLevels, type ShareResult } from "@/lib/audio/call-capture";
import { MeetingRecorder } from "@/lib/audio/recorder";
import { LiveStream, STOP_FLUSH_MAX_MS, type HeartbeatInfo, type StreamHealth, type StreamStatus } from "@/lib/audio/stream";
import { runEndFlow } from "@/lib/live/end-flow";
import { addRuns, applyCorrections, applyMerge, type HeardRun, type RecentRun } from "@/lib/live/turns";
import { SIGNED_IN_CHANNEL, SIGNED_IN_PATH } from "@/lib/live/signed-in";
import { startDriveConsent } from "@/app/(app)/drive-consent-actions";
import { driveConsentHandoffHref, inDesktopApp } from "@/lib/desktop/app-bridge";
import { stopParam } from "@/lib/ui/limit-copy";
import { ContextPicker, type CreateContext, type PrivatChoice } from "@/components/privat/ContextPicker";
import { GroupPicker, type ForetagChoice, type ForetagEventOffer } from "@/components/foretag/GroupPicker";
import { humanDocTurnsOn, ProtocolChoice, protocolDefaultOn, ProtocolSwitchRow, type ProtocolReason } from "./ProtocolChoice";
import { AgendaStep, missingItemsText, type AgendaChoice, type AgendaFormatOption } from "./AgendaStep";
import { PreparedStart, type PreparedStartInfo } from "./PreparedStart";
import { CallSetup, type CallShareError } from "./CallSetup";
import type { StartError } from "./ConsentStep";
import { LiveMeeting, type LiveNotice } from "./LiveMeeting";
import type { NameRoundEntry } from "./NameRound";
import type { AssignResult, ConnectionState, LivePhase, PersonOption, Speaker, SpeakerChoice, SpeakerKey } from "./types";
import { speakerKeys } from "./types";
import type { LiveTip, LiveTipKind } from "./TipsPanel";
import type { EndStats, TaskAnswer, TaskMode, TaskView } from "@/lib/notes/tasks";
import { useMeetingDocument } from "@/components/document/useMeetingDocument";
import { coalesce, fallbackMs, type SignalKind } from "@/lib/realtime/signals";
import { useMeetingSignals, type SignalConn } from "@/lib/realtime/useMeetingSignals";
import type { EndAsk } from "./EndTasksDialog";

/** Notes count as stale when runs posted this long ago have not reached the Doc yet. */
const STALE_AFTER_MS = 3 * 60_000;
// Live signals (0099_realtime.sql): the page re-reads when the database says something changed.
// The *_POLL_MS paces below are the fallback while the signals are down; while they flow, every
// poll slows to fallbackMs (30–60 s), a safety net for a missed signal.
/** How often the page re-reads the meeting while the final pass runs elsewhere. */
const ENDING_POLL_MS = 5000;
/** How often the speaker list is re-read: often during the name round, calmly after. */
const SPEAKERS_POLL_NAME_ROUND_MS = 4000;
const SPEAKERS_POLL_MS = 15_000;
/** Transcript lines signal often: the speaker list (new voices) re-reads at most this often then. */
const SPEAKERS_LINES_GAP_NAME_ROUND_MS = 2000;
const SPEAKERS_LINES_GAP_MS = 10_000;
/** How often "Uppgifter" is re-read while the meeting runs (a tick is ~45 s). */
/** Drift guard (0088): how often re-heard lines are read. */
const CORRECTIONS_POLL_MS = 20_000;
const TASKS_POLL_MS = 20_000;
/** "Tips från Claude": asked this often while live (the server spaces and caps the calls too). */
const TIPS_EVERY_MS = 150_000;
/** Avsluta waits at most this long for the tasks before asking the usual question (never blocks). */
const TASKS_ASK_TIMEOUT_MS = 5000;
/**
 * "Fråga inte igen" / Ångra: a write the admin asked for. Not the ask's 5 s: aborting a slow but
 * successful write showed "Det gick inte" while the setting had changed (a cold route took 5.5 s).
 */
const TASK_SETTING_TIMEOUT_MS = 20_000;
/** POST /end must answer within this long, or the page offers a retry (C6). */
const END_TIMEOUT_MS = 15_000;
/** Avsluta waits at most this long for the last audio chunk to upload (it never blocks the end). */
const AUDIO_FINISH_MS = 5000;

/** GET/POST/PATCH /api/meetings/[id]/speakers answer this. */
interface SpeakerView {
  currentElSessionId: string | null;
  nameRoundDone: boolean;
  speakers: Speaker[];
  people: PersonOption[];
  /** GET only: the recent transcript runs (turns and quotes after a reload). */
  recent?: RecentRun[];
}

export interface LiveMeetingInfo {
  id: string;
  status: "live" | "ending" | "done" | "abandoned";
  startedAt: string;
  docUrl: string;
  title: string;
  /** The server's open (or last) ElevenLabs session: passed as closingSessionId on resume. */
  currentElSessionId: string | null;
  /** live, or abandoned < 2 h ago: offer "Fortsätt mötet". */
  resumable: boolean;
  /** Live and another tab is recording it right now: the resume screen offers "Ta över här". */
  connectedElsewhere?: boolean;
  lastTickOkAt: string | null;
  docPaused: boolean;
  /** Seconds the meeting lasted, for an ended meeting. */
  durationSeconds?: number;
  /** Held in a video call (0058): resuming shares the call tab again. */
  captureSource?: CaptureSource;
  /** A Testmöte: the server plays a fictional meeting back; nobody records it from a tab. */
  isTest?: boolean;
  /** Started with "Skriv inte i protokollet": no Doc, and the notes say the protokoll is left alone. */
  protocolUntouched?: boolean;
  /** "Tips från Claude": this user started the meeting (only they get the private tips). */
  tips?: boolean;
}

/** "Tips från Claude" on or off, remembered in this browser; null: never chosen (on for the starter). */
const TIPS_KEY = "simon-says.live.tips";
function readTipsPref(): boolean | null {
  try {
    const v = window.localStorage.getItem(TIPS_KEY);
    return v === "1" ? true : v === "0" ? false : null;
  } catch {
    return null;
  }
}
function writeTipsPref(on: boolean): void {
  try {
    window.localStorage.setItem(TIPS_KEY, on ? "1" : "0");
  } catch {
    // Not remembered: fine.
  }
}
/** How often the page asks for tips. The e2e suite (never production) may shorten it. */
function tipsEveryMs(): number {
  if (process.env.NODE_ENV !== "production" && typeof window !== "undefined") {
    const v = (window as unknown as { __tipsEveryMs?: unknown }).__tipsEveryMs;
    if (typeof v === "number" && v > 0) return v;
  }
  return TIPS_EVERY_MS;
}

export interface LiveMeetingControllerProps {
  /** Röster (0081): voice recognition is on; the consent step says so. */
  voiceId?: boolean;
  orgId: string;
  orgName: string;
  orgHref: string;
  shareTranscript: boolean;
  /** null: a new meeting (consent step first). */
  meeting: LiveMeetingInfo | null;
  /** The meeting was stopped by a limit (4 h, caps), not by a person (`?stoppat=<reason>`). */
  autoStopped?: boolean;
  /** Which limit (from `?stoppat=`), for the copy. */
  stopReason?: string | null;
  /** `?svar=ej-sparade`: the Avsluta answers came after the meeting had already ended. */
  answersLost?: boolean;
  /** Members the Doc could not be shared with at start (from the `started` event); null: unknown. */
  shareFailed?: number | null;
  /** The new Doc missed the förening's meeting folder (the starter's Google account hasn't opened it). */
  missedMeetingFolder?: boolean;
  /** New meeting: the formats the start screen offers (default first). */
  formats?: AgendaFormatOption[];
  /** New meeting: the template picked on the Nästa möte card (`?mall=`), preselected (a Företag: the Doc's format); absent: the default. */
  initialFormat?: Pick<AgendaChoice, "formatProfileId" | "formatKind"> | null;
  /** The Google Picker is configured; off: only a new Doc (as before A11). */
  pickerEnabled?: boolean;
  /** New meeting from "Starta" on a calendar event (todo #14): its id (sent to the server) and title (shown). */
  calendarEvent?: { id: string; title: string } | null;
  /**
   * A Privat recording (0045). New: the contexts to pick from (ContextPicker replaces the agenda
   * step) and how to add one. Either way: where the summary is shown and the back link's words.
   */
  privat?: {
    contexts?: { id: string; name: string }[];
    initialContextId?: string | null;
    createContext?: CreateContext;
    summaryHref: string | null;
    backLabel: string;
    /** An ended recording opened later: what the screen may say about the e-mailed summary. */
    endedHint?: EndedSummaryHint;
  };
  /** A new Företag meeting (0050): the groups for "Möte för" (tree order) and the starter's own (preselected). */
  foretag?: {
    groups: { id: string; name: string; depth: number }[];
    initialGroupId: string | null;
    /** The event happening now in the starter's calendar, offered to confirm (never attached by itself). */
    event?: ForetagEventOffer | null;
  };
  /**
   * A new meeting in a förening with groups (0054): "Möte för" and Privat möte above its usual
   * agenda step (formats and agenda Docs stay). Absent: a förening without groups, exactly as before.
   */
  groups?: {
    groups: { id: string; name: string; depth: number }[];
    initialGroupId: string | null;
  };
  /**
   * "Ladda upp" (0074): the förening's documents live in Simon Says. No agenda step (no agenda
   * Doc, no learned format): the meeting runs in Enkel and its notes show on the live page.
   */
  docless?: boolean;
  /**
   * Förbered möte (0096): the agenda prepared for this meeting, preselected ("Starta med den");
   * the meeting's document starts from it. Absent: nothing prepared.
   */
  prepared?: PreparedStartInfo | null;
  /**
   * A new meeting of a förening that writes Google Docs: offer "Skriv inte i protokollet" (this
   * meeting writes no Doc). On by default for a member who isn't an admin, and when the förening's
   * folder already has today's Doc written by a person (found by the agenda step).
   */
  protocol?: { isAdmin: boolean };
}

function initialPhase(m: LiveMeetingInfo | null): LivePhase {
  if (!m) return "consent";
  if (m.status === "ending") return "ending";
  if (m.resumable) return "resume";
  return "ended";
}

/** Stable: AgendaStep reports its choice in an effect that depends on `formats`. */
const NO_FORMATS: AgendaFormatOption[] = [];

/** How often a Testmöte's page re-reads the meeting while the server plays it back. */
const TEST_POLL_MS = 15_000;

const RUNNING: LivePhase[] = ["starting", "live", "paused", "name-round", "error"];

/**
 * The live page's state machine: mic (MicCapture) → LiveStream → the presentational
 * LiveMeeting. New meeting: consent → Start (mic first, from the click, then POST /api/meetings
 * creates the Doc) → live. Reopened meeting: "Fortsätt mötet" (also a click, so the mic and
 * Safari's audio may start). Stopp: LiveStream drains and posts, then POST /end.
 */
export function LiveMeetingController(props: LiveMeetingControllerProps) {
  const router = useRouter();
  const [meeting, setMeeting] = useState<LiveMeetingInfo | null>(props.meeting);
  const t = useTranslations("live.controller");
  const tPicker = useTranslations("privat.picker");
  const tCall = useTranslations("live.call");
  const locale = useLocale();
  const [phase, setPhase] = useState<LivePhase>(() => initialPhase(props.meeting));
  const [startError, setStartError] = useState<StartError>(null);
  const [startErrorText, setStartErrorText] = useState<string | null>(null);
  /** The server's error code of a failed start (agenda_* offers "Skapa nytt dokument i stället"). */
  const [startErrorCode, setStartErrorCode] = useState<string | null>(null);
  const [agenda, setAgendaState] = useState<AgendaChoice | null>(null);
  /** The AgendaStep's latest choice, set as it reports it: Start reads this, never a render behind. */
  const agendaRef = useRef<AgendaChoice | null>(null);
  const setAgenda = useCallback((choice: AgendaChoice | null) => {
    agendaRef.current = choice;
    setAgendaState(choice);
  }, []);
  const [privatChoice, setPrivatChoice] = useState<PrivatChoice | null>(null);
  const [foretagChoice, setForetagChoice] = useState<ForetagChoice | null>(null);
  /** A förening with groups (0054): "Möte för" and Privat möte, sent with the agenda choice. */
  const [groupChoice, setGroupChoice] = useState<ForetagChoice | null>(null);
  /**
   * The prepared agenda is the whole org's: only a meeting for the whole org starts from it (no
   * group, not a Privat möte, no customer). A narrower start shows no switch and sends no prepId;
   * the server checks the same (lib/meetings/start.ts prepFitsAudience).
   */
  const audience = props.foretag ? foretagChoice : groupChoice;
  const customerEvent = Boolean(props.foretag && foretagChoice?.calendarEventId && props.foretag.event?.customerDomain);
  const prepOffered = Boolean(props.prepared) && (!audience || (audience.groupId === null && !audience.private)) && !customerEvent;
  /** Förbered möte (0096): start from the prepared agenda (preselected when there is one). */
  const [usePrep, setUsePrep] = useState(true);
  // The growth loop (0067): invite attendees without an account after this meeting (default on).
  const [inviteGuests, setInviteGuests] = useState(true);
  /** Remounts the AgendaStep on "new Doc", confirmed (after an agenda_* error). */
  const [agendaKey, setAgendaKey] = useState(0);
  /** "Skriv inte i protokollet" (offered with `protocol`): this meeting writes no Doc. */
  const [noDoc, setNoDoc] = useState(() => (props.protocol ? protocolDefaultOn(props.protocol.isAdmin) : false));
  const [noDocReason, setNoDocReason] = useState<ProtocolReason>(() => (props.protocol && protocolDefaultOn(props.protocol.isAdmin) ? { kind: "member" } : null));
  /** The starter used the switch: nothing found later changes it. */
  const noDocTouched = useRef(false);
  /** The agenda step is mounted once shown, and kept (hidden) under the switch: its choice survives. */
  const [agendaShown, setAgendaShown] = useState(!noDoc);
  /** Bumped on each flip: the switch moves between the tile and the agenda step's row, focus follows. */
  const [noDocFlips, setNoDocFlips] = useState(0);
  const onNoDocChange = (on: boolean) => {
    noDocTouched.current = true;
    setNoDocFlips((n) => n + 1);
    setNoDoc(on);
    if (!on) setAgendaShown(true);
  };
  const onHumanDoc = useCallback((doc: { name: string }) => {
    if (!humanDocTurnsOn(noDocTouched.current, { prepared: false })) return;
    setNoDoc(true);
    setNoDocReason({ kind: "human-doc", name: doc.name });
  }, []);
  /** The running meeting writes no Doc by the starter's choice (the notes say so). */
  const [protocolUntouched, setProtocolUntouched] = useState(props.meeting?.protocolUntouched ?? false);
  /** The format override kept across that remount. */
  const [keptFormat, setKeptFormat] = useState<Pick<AgendaChoice, "formatProfileId" | "formatKind"> | null>(props.initialFormat ?? null);
  const [connection, setConnection] = useState<ConnectionState>("ok");
  const [partial, setPartial] = useState("");
  /** The diarized runs heard so far (the stream's, seeded by the server's recent ones): the turns. */
  const [heard, setHeard] = useState<HeardRun[]>([]);
  const [micLevel, setMicLevel] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [autoStopped, setAutoStopped] = useState(props.autoStopped ?? false);
  /** When Stopp was pressed (or the stream stopped): the timer freezes there. */
  const [stoppedAt, setStoppedAt] = useState<number | null>(null);
  const [minutesLeft, setMinutesLeft] = useState<number | null>(null);
  const [docPaused, setDocPaused] = useState(props.meeting?.docPaused ?? false);
  const [docPausedForening, setDocPausedForening] = useState(false);
  /** Notes writes failing, and why (the heartbeat says): the notes say so in plain words. */
  const [notesFailure, setNotesFailure] = useState<"usage_limit" | "failing" | null>(null);
  const [lastTickOkAt, setLastTickOkAt] = useState<string | null>(props.meeting?.lastTickOkAt ?? null);
  const [now, setNow] = useState(() => Date.now());
  const [health, setHealth] = useState<StreamHealth>({ audioStalled: false, postsFailing: false, authLost: false, quiet: false });
  /** The page's first connection is still being made (not a reconnect). */
  const [firstConnect, setFirstConnect] = useState(false);
  /** While reconnecting: when the next attempt is made ("Ansluter igen om N s", R2). */
  const [retryAt, setRetryAt] = useState<number | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  /** The cap behind a warning or an automatic stop. */
  const [limitReason, setLimitReason] = useState<string | null>(props.stopReason ?? null);
  const [shareFailed, setShareFailed] = useState<number | null>(props.shareFailed ?? null);
  /** Required items (stadgar) the agenda Doc lacks, from the start response (C2); dismissable. */
  const [missingItems, setMissingItems] = useState<string | null>(null);
  const [missedFolder, setMissedFolder] = useState(props.missedMeetingFolder === true);
  /** After Avsluta: lines still waiting for the net, and whether POST /end failed. */
  const [pendingRuns, setPendingRuns] = useState(0);
  const [endFailed, setEndFailed] = useState(false);
  /** After Avsluta while signed out: lines that need a new sign-in to be saved (R3). */
  const [signedOutUnsent, setSignedOutUnsent] = useState<number | null>(null);
  /** Another tab (or laptop) took over this meeting's session. */
  const [superseded, setSuperseded] = useState(false);
  /** The stream's last refusal code (e.g. "not_member": signed in with an account outside the förening). */
  const [refusal, setRefusal] = useState<string | null>(null);
  const [speakers, setSpeakers] = useState<Speaker[]>([]);
  const [people, setPeople] = useState<PersonOption[]>([]);
  const [currentSession, setCurrentSession] = useState<string | null>(null);
  const [nameRoundBusy, setNameRoundBusy] = useState(false);
  /** The name round is on (a new meeting, until "Klar", "Hoppa över" or the server ran it). */
  const nameRoundOpen = useRef(false);

  const capture = useRef<MicCapture | CallCapture | null>(null);
  /** "Var hålls mötet?": the room (laptop mic) or a video call (the call tab + the mic). */
  const [source, setSource] = useState<CaptureSource>(props.meeting?.captureSource ?? "room");
  /** Read after mount: the server can't know the browser. */
  const [callSupport, setCallSupport] = useState<TabAudioSupport>("ok");
  useEffect(() => setCallSupport(tabAudioSupport(navigator)), []);
  /** A video call in a browser without tab audio: the user chose to record the mic only. */
  const [micOnly, setMicOnly] = useState(false);
  const [callShared, setCallShared] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [callError, setCallError] = useState<CallShareError | null>(null);
  const [callLevels, setCallLevels] = useState<CallLevels | null>(null);
  /** Live: the call tab stopped being shared (paused until it is shared again). */
  const [callLost, setCallLost] = useState(false);
  const [reshareNoAudio, setReshareNoAudio] = useState(false);
  /** The user pressed Paus (and not Fortsätt since). */
  const userPaused = useRef(false);
  /** The stream is paused because the call tab went away (Dela fliken igen resumes it). */
  const pausedForCall = useRef(false);
  /** Capture the call tab (not only the mic): a video call where the browser can share tab audio. */
  const tabCapture = source === "call" && callSupport === "ok" && !micOnly;
  const stream = useRef<LiveStream | null>(null);
  /** The meeting's audio, saved 90 days for the team (lib/audio/recorder.ts). Never awaited by the live path. */
  const audioRec = useRef<MeetingRecorder | null>(null);
  const userStopped = useRef(false);
  /** An end is under way (Avsluta, or the stream stopped on its own): a second Avsluta does nothing. */
  const endStarted = useRef(false);
  /** Set once the user chose to leave, so the beforeunload prompt doesn't ask a second time. */
  const leaving = useRef(false);
  /** When posted runs were acknowledged; pruned once a notes write is newer. */
  const postedAt = useRef<number[]>([]);

  const mic = () => (capture.current ??= tabCapture ? new CallCapture() : new MicCapture());
  /** The call capture, made from scratch if the room's mic capture is open. */
  const callCapture = (): CallCapture => {
    if (capture.current instanceof CallCapture) return capture.current;
    capture.current?.stop();
    const cap = new CallCapture();
    capture.current = cap;
    return cap;
  };
  /** A Privat recording started on this page: its summary page once it ends. */
  const privatMeetingId = useRef<string | null>(null);

  // The server page re-renders (router.refresh) while ending; follow its status.
  useEffect(() => {
    const m = props.meeting;
    if (!m) return;
    setMeeting((cur) => (cur && cur.id === m.id ? { ...cur, status: m.status, resumable: m.resumable, durationSeconds: m.durationSeconds } : cur));
    // Ending, or a resume screen whose meeting finished meanwhile (a Testmöte's playback ended):
    // move on to what the meeting is now, never offer to continue a finished one.
    if (m.status !== "ending") setPhase((p) => (p === "ending" || (p === "resume" && !m.resumable) ? initialPhase(m) : p));
  }, [props.meeting]);

  // Signed in again in the other tab (/inloggad): send what waits now (U8).
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const ch = new BroadcastChannel(SIGNED_IN_CHANNEL);
    ch.onmessage = () => stream.current?.signedInAgain();
    return () => ch.close();
  }, []);

  // Clock for the timer, "uppdaterat för N min sedan" and the stale check.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // A stopped page says so in the tab title too: the laptop is often in another tab (C2).
  useEffect(() => {
    if (phase !== "error") return;
    const stopped = t("tabStopped");
    const before = document.title;
    document.title = stopped;
    return () => {
      document.title = before === stopped ? t("tabMeeting") : before;
    };
  }, [phase, t]);

  // A Testmöte playing back on the server: re-read the meeting now and then, so the page moves on
  // to the meeting's page by itself once the playback (and its final pass) is done.
  const testPlayback = phase === "resume" && meeting?.isTest === true && meeting.status === "live";
  useEffect(() => {
    if (!testPlayback) return;
    const t = setInterval(() => router.refresh(), TEST_POLL_MS);
    return () => clearInterval(t);
  }, [testPlayback, router]);

  // Leaving while the mic runs (or lines still wait for the net after Avsluta) loses them: ask
  // first, and post what we have.
  const holding = RUNNING.includes(phase) || pendingRuns > 0;
  useEffect(() => {
    if (!holding) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (leaving.current) return;
      e.preventDefault();
      e.returnValue = "";
    };
    const exit = () => stream.current?.flushOnExit();
    window.addEventListener("beforeunload", warn);
    window.addEventListener("pagehide", exit);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("pagehide", exit);
    };
  }, [holding]);

  // Stop the mic if the component goes away (client navigation).
  useEffect(
    () => () => {
      stream.current?.flushOnExit();
      capture.current?.stop();
      audioRec.current?.close();
    },
    [],
  );

  /**
   * Post every waiting line (C6: "N rader väntar på nätet" meanwhile), then POST /end, then
   * load the meeting's own page: the server decides what it shows (finalizing while `ending`,
   * then ended). That also leaves `/meetings/ny/…`'s tree, which has no meeting. A failed /end
   * keeps the page here with a retry instead of navigating away from unsent work.
   */
  const endOnServer = useCallback(
    async (id: string, auto: boolean, reason?: string | null, endWithoutUnsent = false, answers: TaskAnswer[] = [], stats?: EndStats) => {
      endStarted.current = true;
      setPhase("ending");
      setStoppedAt((t) => t ?? Date.now());
      setEndFailed(false);
      setSignedOutUnsent(null);
      /** The meeting had already ended elsewhere and its final pass had started: the answers were not saved. */
      let answersLost = false;
      // The last audio chunk uploads alongside the drain; bounded, so it never holds up Avsluta.
      const audioDone = audioRec.current?.finish(AUDIO_FINISH_MS) ?? Promise.resolve();
      const outcome = await runEndFlow({
        stream: stream.current,
        drainRoundMs: STOP_FLUSH_MAX_MS,
        onPending: setPendingRuns,
        endWithoutUnsent,
        // /end claims `ending` and answers at once; the final pass runs on the server (R1).
        postEnd: async () => {
          const res = await fetch(`/api/meetings/${id}/end`, {
            method: "POST",
            signal: AbortSignal.timeout(END_TIMEOUT_MS),
            // The Avsluta dialog's Vem / När / Klart när (the final pass writes them to the Doc),
            // and how the dialog was met (counts only), sent even when nothing was filled in.
            ...(answers.length || stats
              ? { headers: { "content-type": "application/json" }, body: JSON.stringify({ answers, ...(stats ? { stats } : {}) }) }
              : {}),
          });
          if (res.ok && answers.length) {
            const body = (await res.json().catch(() => null)) as { answers?: string } | null;
            answersLost = body?.answers === "not_saved";
          }
          return res.status;
        },
      });
      if (outcome.kind === "end_failed") {
        setEndFailed(true);
        setBusy(false);
        return;
      }
      if (outcome.kind === "signed_out") {
        setSignedOutUnsent(outcome.unsent);
        setBusy(false);
        return;
      }
      leaving.current = true;
      await audioDone;
      const query = [auto ? `stoppat=${stopParam(reason)}` : null, answersLost ? "svar=ej-sparade" : null].filter(Boolean).join("&");
      window.location.replace(`/meetings/${id}${query ? `?${query}` : ""}`);
    },
    [],
  );

  const onStreamState = useCallback(
    (s: StreamStatus, id: string) => {
      setRefusal(s.state === "error" ? (s.refusal ?? null) : null);
      setStreamError(s.state === "error" ? (s.error ?? null) : null);
      setFirstConnect(s.state === "connecting");
      setRetryAt(s.state === "reconnecting" ? (s.retryAt ?? null) : null);
      setConnection(s.connection === "ok" && (s.state === "connecting" || s.state === "reconnecting") ? "reconnecting" : s.connection);
      switch (s.state) {
        case "connecting":
        case "live":
        case "reconnecting":
          setPhase(nameRoundOpen.current ? "name-round" : "live");
          return;
        case "paused":
          setPhase("paused");
          return;
        case "stopping":
          setPhase("ending");
          setStoppedAt((t) => t ?? Date.now());
          return;
        case "stopped":
          if (s.superseded) {
            // The other tab runs the meeting now: don't end it, just stop listening here.
            capture.current?.stop();
            setSuperseded(true);
            return;
          }
          if (userStopped.current) return; // onStop posts /end itself
          setAutoStopped(Boolean(s.autoStopped));
          if (s.stopReason) setLimitReason(s.stopReason);
          setBusy(true);
          void endOnServer(id, Boolean(s.autoStopped), s.stopReason);
          return;
        case "error":
          if (s.error === "limit" || s.error === "not_live") {
            // A cap or the meeting ended elsewhere: stop cleanly (posts what we have), then end.
            setAutoStopped(true);
            if (s.refusal) setLimitReason(s.refusal);
            userStopped.current = true;
            setBusy(true);
            void (async () => {
              await stream.current?.stop({ autoStopped: true, ...(s.refusal ? { reason: s.refusal } : {}) });
              capture.current?.stop();
              await endOnServer(id, true, s.refusal);
            })();
            return;
          }
          setPhase("error");
          return;
      }
    },
    [endOnServer],
  );

  const runStream = useCallback(
    async (m: LiveMeetingInfo, cap: MicCapture | CallCapture) => {
      const s = new LiveStream({
        meetingId: m.id,
        audio: cap,
        initialClosingSessionId: m.currentElSessionId,
        wakeLock: "wakeLock" in navigator ? { request: () => navigator.wakeLock.request("screen") } : null,
        visibility: {
          isVisible: () => document.visibilityState === "visible",
          onChange: (cb) => {
            document.addEventListener("visibilitychange", cb);
            return () => document.removeEventListener("visibilitychange", cb);
          },
        },
        isOnline: () => navigator.onLine,
        log: (msg, detail) => console.info(`[live] ${msg}`, detail ?? ""),
      });
      stream.current = s;
      // Record exactly what goes to the transcription, only while it runs: Pausa, a lost call
      // tab and every stop end the chunk at once. Testmöte never gets here (no live stream).
      audioRec.current?.close();
      const rec = new MeetingRecorder({ meetingId: m.id, log: (msg, detail) => console.info(`[live] ${msg}`, detail ?? "") });
      audioRec.current = rec;
      rec.setStream(cap.recordStream);
      cap.onRecordStream = (st) => rec.setStream(st);
      s.on("state", (st) => rec.setActive(st.state === "connecting" || st.state === "live" || st.state === "reconnecting"));
      s.on("state", (st) => onStreamState(st, m.id));
      s.on("partial", setPartial);
      // A diarized run is a turn line now: the half-heard partial it came from is done.
      s.on("runs", (runs) => {
        const at = Date.now();
        setHeard((kept) => addRuns(kept, runs.map((r, i) => ({ ...r, order: at + i / 1000 }))));
        setPartial("");
      });
      s.on("merged", (merge) => setHeard((kept) => applyMerge(kept, merge)));
      s.on("heartbeat", (h: HeartbeatInfo) => {
        setMinutesLeft(h.minutesLeft ?? null);
        if (h.reason !== undefined) setLimitReason(h.reason ?? null);
        if (h.docPaused !== undefined) setDocPaused(h.docPaused);
        setDocPausedForening(Boolean(h.docPaused && h.docPausedForening));
        if (h.notesFailure !== undefined) setNotesFailure(h.notesFailure ?? null);
        if (h.lastTickOkAt !== undefined) {
          setLastTickOkAt(h.lastTickOkAt);
          const ok = h.lastTickOkAt ? Date.parse(h.lastTickOkAt) : 0;
          postedAt.current = postedAt.current.filter((t) => t > ok);
        }
      });
      s.on("posted", () => postedAt.current.push(Date.now()));
      s.on("health", setHealth);
      // Stopp's own drain reports what still waits for the net (C6).
      s.on("pending", setPendingRuns);
      // The consent check's meter hands over to the stream's level (throttled for React).
      cap.stopCheck();
      if (cap instanceof CallCapture) {
        // The call tab was closed or "Sluta dela" pressed: pause (nothing half-heard is sent) and ask.
        cap.onCallEnded = () => {
          setCallLost(true);
          setReshareNoAudio(false);
          // Paused for the lost tab, unless the user had already paused: then it stays theirs.
          pausedForCall.current = !userPaused.current;
          s.pause();
        };
      }
      let lastLevelAt = 0;
      s.on("level", (level) => {
        const t = Date.now();
        if (t - lastLevelAt < 500) return;
        lastLevelAt = t;
        setMicLevel(level);
      });
      await s.start();
    },
    [onStreamState],
  );

  const micProblem = (e: unknown): StartError => {
    const name = (e as { name?: string } | null)?.name;
    if (name === "NotAllowedError" || name === "SecurityError") return "mic-denied";
    return "mic-missing";
  };

  /** A share result's error for the start screen, or null when there is nothing to say. */
  const shareError = (r: ShareResult): CallShareError | null =>
    r.ok || r.reason === "cancelled" || r.reason === "mic" ? null : r.reason;

  /** "Välj mötesfliken": the picker opens from this click; then the meters. */
  const onShare = () => {
    const cap = callCapture();
    setSharing(true);
    setCallError(null);
    setStartError(null);
    let lastAt = 0;
    cap.onLevels = (l) => {
      const t = Date.now();
      if (t - lastAt < 150) return;
      lastAt = t;
      setCallLevels(l);
    };
    // Sharing stopped before Start ("Sluta dela", the tab closed): Start waits for a tab again.
    // runStream replaces this with the live meeting's pause once the meeting starts.
    cap.onCallEnded = () => {
      if (capture.current !== cap) return;
      setCallShared(false);
      setCallLevels(null);
      setCallError("stopped");
    };
    void cap.share().then((r) => {
      if (capture.current !== cap) return;
      setSharing(false);
      setCallShared(cap.sharing);
      setCallError(shareError(r));
      if (!r.ok && r.reason === "mic") setStartError(micProblem(r.error));
    });
  };

  /** "Var hålls mötet?" changed: let go of whatever was opened for the other choice. */
  const onSourceChange = (s: CaptureSource) => {
    capture.current?.stop();
    capture.current = null;
    setMicLevel(null);
    setCallShared(false);
    setSharing(false);
    setCallLevels(null);
    setCallError(null);
    setStartError(null);
    setSource(s);
  };

  /** Live: "Dela fliken igen" (from the click), then carry on where the pause left off. */
  const onReshare = () => {
    const cap = capture.current;
    if (!(cap instanceof CallCapture)) return;
    void cap.share().then((r) => {
      if (r.ok) {
        setCallLost(false);
        setReshareNoAudio(false);
        // Only undo our own pause: a pause the user chose stays until they press Fortsätt.
        if (pausedForCall.current && !userPaused.current) stream.current?.resume();
        pausedForCall.current = false;
      } else if (r.reason === "no-audio" || r.reason === "not-tab") {
        setReshareNoAudio(true);
      }
    });
  };

  /** Consent step: Starta mötet. The mic is asked for first, straight from the click. */
  const onStart = () => {
    const cap = mic();
    const opened = cap.open();
    setPhase("starting");
    setStartError(null);
    setStartErrorText(null);
    setStartErrorCode(null);
    const choice = agendaRef.current;
    const privatStart = props.privat ? privatChoice : null;
    const foretagStart = props.foretag ? foretagChoice : null;
    const groupStart = props.groups ? groupChoice : null;
    const noDocStart = Boolean(props.protocol) && noDoc && !privatStart && !foretagStart;
    void (async () => {
      try {
        await opened;
      } catch (e) {
        setMicLevel(null);
        setStartError(micProblem(e));
        setPhase("consent");
        return;
      }
      let created: {
        meetingId: string;
        docUrl: string;
        title: string;
        shareFailed?: number;
        missedMeetingFolder?: boolean;
        warnings?: string[];
      };
      try {
        const res = await fetch("/api/meetings", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            // Which consent was given: a video call (0058) is recorded as such.
            ...(source === "call" ? { captureSource: "call" } : {}),
            ...(privatStart ? { orgId: props.orgId, consent: true, contextId: privatStart.contextId, withDoc: privatStart.withDoc } : foretagStart ? { orgId: props.orgId, consent: true, groupId: foretagStart.groupId, private: foretagStart.private, ...(keptFormat?.formatProfileId ? { formatProfileId: keptFormat.formatProfileId } : keptFormat?.formatKind ? { formatKind: keptFormat.formatKind } : {}), ...(foretagStart.calendarEventId ? { calendarEventId: foretagStart.calendarEventId, attendeeIds: foretagStart.attendeeIds } : {}), ...(props.prepared && prepOffered && usePrep ? { prepId: props.prepared.id } : {}) } : noDocStart ? {
            // "Skriv inte i protokollet": nothing about a Doc is sent; who the meeting is for stays.
            orgId: props.orgId,
            consent: true,
            docMode: "none",
            ...(props.calendarEvent ? { calendarEventId: props.calendarEvent.id } : {}),
            ...(groupStart ? { groupId: groupStart.groupId, private: groupStart.private } : {}),
            ...(inviteGuests ? {} : { inviteAttendees: false }),
          } : {
            orgId: props.orgId,
            consent: true,
            agendaDocId: choice?.agendaDocId ?? null,
            // The Simon Says document (PR D): the template picked on the Nästa möte card (`?mall=`).
            formatProfileId: choice?.formatProfileId ?? (props.docless ? (keptFormat?.formatProfileId ?? null) : null),
            formatKind: choice?.formatKind ?? (props.docless ? (keptFormat?.formatKind ?? null) : null),
            transcriptInDoc: choice?.agendaDocId ? choice.transcriptInDoc : null,
            // Only for a new Doc in a format; the server re-reads the titles.
            // The server reads the event again with the starter's own grant.
            ...(props.calendarEvent ? { calendarEventId: props.calendarEvent.id } : {}),
            // A förening with groups: who the meeting is for.
            ...(groupStart ? { groupId: groupStart.groupId, private: groupStart.private } : {}),
            // The starter turned the invite mail off for this meeting.
            ...(inviteGuests ? {} : { inviteAttendees: false }),
            // Förbered möte (0096): the server re-reads it as the starter.
            ...(props.prepared && prepOffered && usePrep ? { prepId: props.prepared.id } : {}),
          }),
          }),
        });
        const json = (await res.json().catch(() => null)) as ({ message?: string; error?: string } & Partial<typeof created>) | null;
        if (!res.ok || !json?.meetingId) {
          cap.stop();
          // The mic is let go: no frozen meter; Testa mikrofonen comes back.
          setMicLevel(null);
          setStartError(res.status === 429 ? "limit" : "start-failed");
          setStartErrorText(json?.message ?? null);
          setStartErrorCode(typeof json?.error === "string" ? json.error : null);
          setPhase("consent");
          return;
        }
        created = json as typeof created;
      } catch {
        cap.stop();
        setMicLevel(null);
        setStartError("start-failed");
        setStartErrorText(t("offline"));
        setPhase("consent");
        return;
      }
      const m: LiveMeetingInfo = {
        id: created.meetingId,
        status: "live",
        startedAt: new Date().toISOString(),
        docUrl: created.docUrl,
        title: created.title,
        currentElSessionId: null,
        resumable: true,
        lastTickOkAt: null,
        docPaused: false,
        captureSource: source,
        // This user starts it: the private tips are theirs.
        tips: true,
      };
      setMeeting(m);
      if (privatStart) privatMeetingId.current = m.id;
      if (noDocStart) setProtocolUntouched(true);
      setShareFailed(typeof created.shareFailed === "number" ? created.shareFailed : null);
      setMissingItems(missingItemsText(Array.isArray(created.warnings) ? created.warnings : null, locale));
      setMissedFolder(created.missedMeetingFolder === true);
      // The address becomes the meeting's own, so a reload offers "Fortsätt mötet".
      window.history.replaceState(null, "", `/meetings/${m.id}`);
      nameRoundOpen.current = true;
      setPhase("name-round");
      await runStream(m, cap);
    })();
  };

  /** "Fortsätt mötet": back to live on the server, then the mic (from the click) and a new session. */
  const onResumeMeeting = () => {
    if (!meeting) return;
    // A video call: the call tab is picked again from this click (it can't survive a reload).
    const callCap = meeting.captureSource === "call" && callSupport === "ok" ? callCapture() : null;
    const cap = callCap ?? mic();
    const opened: Promise<ShareResult | void> = callCap ? callCap.share() : cap.open();
    setBusy(true);
    setStartError(null);
    setStartErrorText(null);
    void (async () => {
      try {
        const r = await opened;
        if (r && !r.ok) {
          setBusy(false);
          if (r.reason === "mic") setStartError(micProblem(r.error));
          else if (r.reason !== "cancelled") setStartError(`call-${r.reason}`);
          return;
        }
      } catch (e) {
        setStartError(micProblem(e));
        setBusy(false);
        return;
      }
      try {
        const res = await fetch(`/api/meetings/${meeting.id}/resume`, { method: "POST" });
        if (!res.ok) {
          cap.stop();
          const json = (await res.json().catch(() => null)) as { error?: string } | null;
          setStartError("start-failed");
          setStartErrorText(
            json?.error === "org_busy"
              ? t("orgBusy")
              : json?.error === "too_old"
                ? t("tooOld")
                : null,
          );
          setBusy(false);
          return;
        }
      } catch {
        cap.stop();
        setStartError("start-failed");
        setStartErrorText(t("offline"));
        setBusy(false);
        return;
      }
      setBusy(false);
      setPhase("live");
      // A resumed abandoned meeting is running again: the timer counts from its start, not its end.
      const resumed: LiveMeetingInfo = { ...meeting, status: "live", durationSeconds: undefined };
      setMeeting(resumed);
      await runStream(resumed, cap);
    })();
  };

  const closeNameRound = useCallback(() => {
    nameRoundOpen.current = false;
    setPhase((p) => (p === "name-round" ? "live" : p));
  }, []);

  const applyView = useCallback(
    (v: SpeakerView) => {
      setSpeakers(v.speakers);
      setPeople(v.people);
      // The server's recent runs come before anything heard live since (order 0…n, oldest first).
      if (v.recent) {
        const recent = v.recent;
        setHeard((kept) => addRuns(kept, recent.map((r, i) => ({ ...r, order: i }))));
      }
      setCurrentSession(v.currentElSessionId);
      // The server ran the round on its own (about two minutes in): the list takes over, and
      // voices without a name show there as "Vem är detta?" (C7). Later sessions (the hourly
      // rollover, reconnects) never reopen the round.
      if (nameRoundOpen.current && v.nameRoundDone) closeNameRound();
    },
    [closeNameRound],
  );

  // Live signals for this meeting (0099_realtime.sql), as the user (RLS): each kind re-reads what
  // it concerns through the usual route, coalesced (a notes write is one read, not twenty).
  const signalHandlers = useRef<{ onSignal: (kind: SignalKind) => void; onRejoin: () => void }>({ onSignal: () => {}, onRejoin: () => {} });
  const signalsOn = Boolean(meeting?.id) && (phase === "name-round" || phase === "live" || phase === "paused" || phase === "ending");
  // Joined: set by the listen below (it needs the document's topic, read further down).
  const [signalsUp, setSignalsUp] = useState(false);
  // The live topic (speakers, lines, corrections): only from the speakers read, only with
  // transcript access (0099_realtime.sql). Null when signed out or access went away.
  const [liveSignals, setLiveSignals] = useState<(SignalConn & { doc: string; live?: string }) | null>(null);

  const speakersUrl = meeting ? `/api/meetings/${meeting.id}/speakers` : null;
  const loadSpeakers = useCallback(async () => {
    if (!speakersUrl) return;
    try {
      const res = await fetch(speakersUrl, { cache: "no-store" });
      if (res.status === 401 || res.status === 403 || res.status === 404) setLiveSignals(null);
      if (res.ok) {
        const v = (await res.json()) as SpeakerView & { signals?: (SignalConn & { doc: string; live?: string }) | null };
        setLiveSignals(v.signals ?? null);
        applyView(v);
      }
    } catch {
      // Next poll.
    }
  }, [speakersUrl, applyView]);

  // The speaker list follows the server while the meeting runs.
  const polling = phase === "name-round" || phase === "live" || phase === "paused";
  const pollMs = fallbackMs(signalsUp && Boolean(liveSignals?.live), phase === "name-round" ? SPEAKERS_POLL_NAME_ROUND_MS : SPEAKERS_POLL_MS, 30_000);
  useEffect(() => {
    if (!polling || !speakersUrl) return;
    void loadSpeakers();
    const t = setInterval(() => void loadSpeakers(), pollMs);
    return () => clearInterval(t);
  }, [polling, pollMs, speakersUrl, loadSpeakers]);

  // "Tips från Claude" (private, the starter's screen only): every TIPS_EVERY_MS while live and
  // on, ask the server for 0–2 pointers. Off when paused. The switch is remembered in this browser.
  const tipsAllowed = Boolean(meeting?.tips) && !meeting?.isTest;
  const [tipsOn, setTipsOnState] = useState(true);
  useEffect(() => {
    const saved = readTipsPref();
    if (saved !== null) setTipsOnState(saved);
  }, []);
  const setTipsOn = useCallback((on: boolean) => {
    setTipsOnState(on);
    writeTipsPref(on);
  }, []);
  const [tips, setTips] = useState<LiveTip[]>([]);
  const shownTips = useRef<string[]>([]);
  const tipsRunning = tipsAllowed && tipsOn && phase === "live" && Boolean(meeting?.id);
  useEffect(() => {
    if (!tipsRunning || !meeting?.id) return;
    const id = meeting.id;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const every = tipsEveryMs();
    const ask = async () => {
      try {
        const res = await fetch(`/api/meetings/${id}/tips`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ shown: shownTips.current.slice(-6) }),
          signal: AbortSignal.timeout(30_000),
        });
        if (res.ok && !stop) {
          const body = (await res.json()) as { tips?: { kind: LiveTipKind; text: string }[] };
          const fresh = (body.tips ?? []).filter((t) => typeof t?.text === "string" && t.text);
          if (fresh.length) {
            shownTips.current = [...shownTips.current, ...fresh.map((t) => t.text)].slice(-12);
            // The newest pointers replace the old ones: what is said now is what matters.
            setTips(fresh.map((t, i) => ({ id: `${Date.now()}-${i}`, kind: t.kind, text: t.text })));
          }
        }
      } catch {
        // Next round.
      }
      if (!stop) timer = setTimeout(() => void ask(), every);
    };
    timer = setTimeout(() => void ask(), every);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [tipsRunning, meeting?.id]);

  // "Uppgifter" (concrete tasks) follows the server like the speaker list, more calmly.
  const [tasks, setTasks] = useState<TaskView[] | undefined>(undefined);
  const tasksUrl = meeting ? `/api/meetings/${meeting.id}/tasks` : null;
  const fetchTasks = useCallback(
    async (timeoutMs?: number): Promise<{ mode: TaskMode; tasks: TaskView[]; admin?: boolean } | null> => {
      if (!tasksUrl) return null;
      try {
        const res = await fetch(tasksUrl, { cache: "no-store", ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}) });
        if (!res.ok) return null;
        const v = (await res.json()) as { mode: TaskMode; tasks: TaskView[]; admin?: boolean };
        setTasks(v.tasks);
        return v;
      } catch {
        return null; // next poll
      }
    },
    [tasksUrl],
  );
  const tasksPolling = phase === "live" || phase === "paused";
  useEffect(() => {
    if (!tasksPolling || !tasksUrl) return;
    void fetchTasks();
    const t = setInterval(() => void fetchTasks(), fallbackMs(signalsUp, TASKS_POLL_MS));
    return () => clearInterval(t);
  }, [tasksPolling, tasksUrl, fetchTasks, signalsUp]);
  // Drift guard (0088): lines the server re-heard in the meeting's language replace what was heard
  // live, marked "rättad" in the whole text. Read when a fix lands (signal), and a calm poll;
  // nothing changes when nothing drifted.
  const correctionsUrl = meeting ? `/api/meetings/${meeting.id}/corrections` : null;
  const readCorrections = useCallback(async () => {
    if (!correctionsUrl) return;
    try {
      const res = await fetch(correctionsUrl, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return;
      const v = (await res.json()) as { corrections?: Pick<HeardRun, "elSessionId" | "segmentIndex" | "runIndex" | "text">[] };
      if (v.corrections?.length) setHeard((kept) => applyCorrections(kept, v.corrections!));
    } catch {
      // next signal or poll
    }
  }, [correctionsUrl]);
  useEffect(() => {
    if (!tasksPolling || !correctionsUrl) return;
    const t = setInterval(() => void readCorrections(), fallbackMs(signalsUp && Boolean(liveSignals?.live), CORRECTIONS_POLL_MS));
    return () => clearInterval(t);
  }, [tasksPolling, correctionsUrl, readCorrections, signalsUp, liveSignals?.live]);

  // While the final pass runs on the server, re-read the meeting until it is done: at once when
  // the meeting row changes (signal), and a poll as the safety net.
  // Not while /end failed or waits for a sign-in: the meeting is still live on the server, and a
  // refresh would turn this page into "Fortsätt mötet" under the user's feet.
  const followEnding = phase === "ending" && !busy && !endFailed && signedOutUnsent == null;
  useEffect(() => {
    if (!followEnding) return;
    const t = setInterval(() => router.refresh(), fallbackMs(signalsUp, ENDING_POLL_MS, 15_000));
    return () => clearInterval(t);
  }, [followEnding, router, signalsUp]);

  // What each signal re-reads. Transcript lines come often: the speaker list follows them calmly.
  const inNameRound = phase === "name-round";
  useEffect(() => {
    const speakersNow = coalesce(() => void loadSpeakers());
    const speakersLines = coalesce(() => void loadSpeakers(), {
      wait: 300,
      maxWait: 1500,
      minGap: inNameRound ? SPEAKERS_LINES_GAP_NAME_ROUND_MS : SPEAKERS_LINES_GAP_MS,
    });
    const tasksNow = coalesce(() => void fetchTasks());
    const correctionsNow = coalesce(() => void readCorrections(), { wait: 300 });
    const endingNow = coalesce(() => router.refresh(), { wait: 200 });
    signalHandlers.current = {
      onSignal: (kind) => {
        if (kind === "speakers") speakersNow.trigger();
        else if (kind === "segments") speakersLines.trigger();
        else if (kind === "notes") tasksNow.trigger();
        else if (kind === "corrections") correctionsNow.trigger();
        else if (kind === "meeting" && followEnding) endingNow.trigger();
      },
      onRejoin: () => {
        speakersNow.trigger();
        tasksNow.trigger();
        correctionsNow.trigger();
        if (followEnding) endingNow.trigger();
      },
    };
    return () => {
      for (const c of [speakersNow, speakersLines, tasksNow, correctionsNow, endingNow]) c.cancel();
    };
  }, [inNameRound, loadSpeakers, fetchTasks, readCorrections, followEnding, router]);
  // A notes write just landed (the heartbeat says so): read the notes and tasks now, so they show
  // on the live page as soon as they are written, not at the next calm poll.
  useEffect(() => {
    if (!tasksPolling || !lastTickOkAt) return;
    void fetchTasks();
  }, [lastTickOkAt, tasksPolling, fetchTasks]);
  // The meeting's document (every meeting, Privat too): read now, every few seconds while the
  // meeting runs and at once when a notes write lands; editable for members (PR A).
  const meetingDoc = useMeetingDocument(meeting?.id ?? null, { poll: tasksPolling, nudge: lastTickOkAt });
  // One listen for the page's other reads: the document's topic (tasks, the meeting ending) and,
  // with transcript access, the live one (speakers, lines, corrections). Shared with the
  // document's own listen (one channel per topic).
  const signalConn = meetingDoc.signals ?? liveSignals;
  const joined = useMeetingSignals(
    signalsOn ? signalConn : null,
    [meetingDoc.signals?.doc ?? liveSignals?.doc, liveSignals?.live],
    { onSignal: (kind) => signalHandlers.current.onSignal(kind), onRejoin: () => signalHandlers.current.onRejoin() },
  );
  useEffect(() => setSignalsUp(joined), [joined]);
  /** Avsluta: the incomplete tasks to ask about, fresh; none when the förening doesn't require them or the read fails. */
  const meetingId = meeting?.id;
  const orgId = props.orgId;
  /** Admins: "Fråga inte igen i den här föreningen" (false) and its Ångra (true), logged with this meeting. */
  const setAsking = useCallback(
    async (on: boolean): Promise<boolean> => {
      try {
        const res = await fetch(`/api/orgs/${orgId}/task-fields`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ on, meetingId }),
          signal: AbortSignal.timeout(TASK_SETTING_TIMEOUT_MS),
        });
        return res.ok;
      } catch {
        return false;
      }
    },
    [orgId, meetingId],
  );
  const askTasks = useCallback(async (): Promise<EndAsk> => {
    const v = await fetchTasks(TASKS_ASK_TIMEOUT_MS);
    if (v?.mode !== "require") return { tasks: [] };
    const owners = [...new Set(people.map((x) => x.name.trim()).filter(Boolean))];
    return { tasks: v.tasks.filter((x) => x.missing.length > 0), owners, ...(v.admin ? { setAsking } : {}) };
  }, [fetchTasks, people, setAsking]);

  /** "Klar": read the names now (the server only fills voices nobody has named). */
  const onNameRoundDone = () => {
    if (!speakersUrl) return closeNameRound();
    setNameRoundBusy(true);
    void (async () => {
      try {
        const res = await fetch(speakersUrl, { method: "POST" });
        if (res.ok) applyView((await res.json()) as SpeakerView);
      } catch {
        // The server's own round still runs; names can be set in the list.
      }
      setNameRoundBusy(false);
      closeNameRound();
    })();
  };

  /**
   * Name a speaker: shown at once (the list and every transcript turn of that voice), saved, then
   * the server's list. A name the server refuses (not a name) is said, and the list goes back.
   */
  /** "Inte samma person": one label out of a merged entry, unnamed again; then the server's list. */
  const onSeparateSpeaker = async (key: SpeakerKey) => {
    if (!speakersUrl) return;
    try {
      const res = await fetch(speakersUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ elSessionId: key.elSessionId, speakerLabel: key.speakerLabel, separate: true }),
      });
      if (res.ok) return applyView((await res.json()) as SpeakerView);
    } catch {
      // fall through: the server's list again
    }
    await loadSpeakers();
  };

  /** "Stämmer inte" (off) or "Ångra" (back on) for an entry's voice; the server's list follows. */
  const onVoiceOffSpeaker = async (key: SpeakerKey, off: boolean) => {
    if (!speakersUrl) return;
    setSpeakers((all) =>
      all.map((s) => (s.elSessionId === key.elSessionId && s.speakerLabel === key.speakerLabel ? { ...s, voiceOff: off, ...(off ? { alsoVoices: undefined } : {}) } : s)),
    );
    try {
      const res = await fetch(speakersUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ elSessionId: key.elSessionId, speakerLabel: key.speakerLabel, voiceOff: off }),
      });
      if (res.ok) return applyView((await res.json()) as SpeakerView);
    } catch {
      // fall through: the server's list again
    }
    await loadSpeakers();
  };

  const onAssignSpeaker = async (key: SpeakerKey, choice: SpeakerChoice): Promise<AssignResult> => {
    if (!speakersUrl) return "failed";
    setSpeakers((all) =>
      all.map((s) =>
        s.elSessionId === key.elSessionId && s.speakerLabel === key.speakerLabel
          ? { ...s, displayName: choice.displayName, needsConfirm: false }
          : s,
      ),
    );
    let result: AssignResult = "failed";
    try {
      const res = await fetch(speakersUrl, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ elSessionId: key.elSessionId, speakerLabel: key.speakerLabel, ...choice }),
      });
      if (res.ok) {
        applyView((await res.json()) as SpeakerView);
        return "ok";
      }
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (body?.error === "bad_name") result = "bad_name";
    } catch {
      // fall through: show the server's list again
    }
    await loadSpeakers();
    return result;
  };

  const nameRound: NameRoundEntry[] = speakers
    .filter((s) => !currentSession || speakerKeys(s).some((k) => k.elSessionId === currentSession))
    .map((s) => ({ key: `${s.elSessionId}::${s.speakerLabel}`, label: s.label, name: s.displayName, needsConfirm: s.needsConfirm }));

  /** The Avsluta dialog's answers, kept for "Försök igen" after a failed POST /end. */
  const endAnswers = useRef<TaskAnswer[]>([]);
  const endStats = useRef<EndStats | undefined>(undefined);
  const onStop = (answers?: TaskAnswer[], stats?: EndStats) => {
    const s = stream.current;
    if (!meeting || endStarted.current) return;
    endStarted.current = true;
    endAnswers.current = answers ?? [];
    endStats.current = stats;
    userStopped.current = true;
    setPhase("ending");
    setBusy(true);
    void (async () => {
      await s?.stop();
      capture.current?.stop();
      await endOnServer(meeting.id, false, undefined, false, answers, stats);
    })();
  };

  /** "Försök igen" after a failed POST /end (or after signing in again). */
  const onRetryEnd = () => {
    if (!meeting) return;
    setBusy(true);
    void endOnServer(meeting.id, autoStopped, limitReason, false, endAnswers.current, endStats.current);
  };

  /** Signed out: end with what the server has; the unsent lines are given up (R3). */
  const onEndWithoutUnsent = () => {
    if (!meeting) return;
    setBusy(true);
    void endOnServer(meeting.id, autoStopped, limitReason, true, endAnswers.current, endStats.current);
  };

  const onEndUnfinished = () => {
    if (!meeting) return;
    setBusy(true);
    void endOnServer(meeting.id, false);
  };

  const onLeave = () => {
    leaving.current = true;
    stream.current?.flushOnExit();
    capture.current?.stop();
    audioRec.current?.close();
    window.location.assign(props.orgHref);
  };

  // Stale notes: runs reached us > 3 min ago and no notes write since.
  const oldestUnwritten = postedAt.current[0];
  const staleMs = oldestUnwritten ? now - oldestUnwritten : 0;
  const staleMinutes = (phase === "live" || phase === "name-round") && staleMs > STALE_AFTER_MS ? Math.floor(staleMs / 60_000) : null;
  const retryInSeconds = retryAt && retryAt > now ? Math.ceil((retryAt - now) / 1000) : null;
  const updatedMinutesAgo = lastTickOkAt ? Math.max(0, Math.floor((now - Date.parse(lastTickOkAt)) / 60_000)) : null;
  const startedAt = meeting?.startedAt;
  const elapsedMs =
    meeting?.durationSeconds !== undefined
      ? meeting.durationSeconds * 1000
      : startedAt
        ? Math.max(0, (stoppedAt ?? now) - Date.parse(startedAt))
        : 0;

  // The sign-in tab lands on /inloggad ("close this tab"), never on this meeting: a second
  // meeting tab would offer "Fortsätt mötet" and take the recording over from this one (U8).
  const reLogin = () => window.open(`/login?next=${SIGNED_IN_PATH}`, "_blank", "noopener");
  // A paused Doc (an older meeting's Google Doc): signing in no longer brings Drive back (identity
  // only), so ask Google for the starter's own Drive again, in a new tab that lands on /inloggad.
  const reconnectDrive = () => {
    // The Mac app: the Drive consent runs in the default browser (the app opens the handoff there).
    if (inDesktopApp()) {
      window.open(driveConsentHandoffHref(SIGNED_IN_PATH), "_blank", "noopener");
      return;
    }
    const tab = window.open("", "_blank");
    if (!tab) return;
    tab.opener = null;
    startDriveConsent(SIGNED_IN_PATH).then(
      ({ url }) => (url ? tab.location.replace(url) : tab.close()),
      () => tab.close(),
    );
  };
  // Silent failures the status line doesn't cover: say what happened and what to do.
  const notice: LiveNotice | null = !["live", "paused", "error", "name-round"].includes(phase)
    ? null
    : callLost && phase !== "error"
      ? {
          tone: phase === "paused" ? "danger" : "warning",
          title: tCall("lostTitle"),
          text: reshareNoAudio ? tCall("lostNoAudio") : phase === "paused" ? tCall("lostPaused") : tCall("lostLive"),
          action: { label: tCall("reshare"), onClick: onReshare },
        }
    : refusal === "meeting_gone"
      ? {
          tone: "danger",
          title: t("goneTitle"),
          text: t("goneText"),
        }
    : refusal === "not_member"
      ? {
          tone: "danger",
          title: t("wrongAccountTitle"),
          text: t("wrongAccountText"),
          action: { label: t("reLogin"), onClick: reLogin },
        }
      : health.authLost
      ? {
          tone: "danger",
          title: t("signedOutTitle"),
          text: t("signedOutText"),
          action: { label: t("reLogin"), onClick: reLogin },
        }
      : health.audioStalled
        ? {
            tone: "danger",
            title: t("noAudioTitle"),
            text: t("noAudioText"),
          }
        : health.postsFailing
          ? {
              tone: "warning",
              title: t("postsTitle"),
              text: t("postsText"),
            }
          : health.quiet && phase !== "paused"
            ? {
                tone: "warning",
                title: t("quietTitle"),
                text: t("quietText"),
              }
            : shareFailed && shareFailed > 0
              ? {
                  // Nothing is wrong with the recording: share the Doc by hand when it suits.
                  tone: "info",
                  title: t("shareTitle", { count: shareFailed }),
                  text: t("shareText"),
                }
              : missedFolder
                ? {
                    // Where the Doc is saved: good to know, not a warning.
                    tone: "info",
                    title: t("folderTitle"),
                    text: t("folderText", { org: props.orgName }),
                    action: { label: t("ok"), onClick: () => setMissedFolder(false) },
                  }
                : missingItems
                ? {
                    // The agenda lacks items the stadgar ask for: a note for later, not a problem now.
                    tone: "info",
                    title: t("missingTitle"),
                    text: missingItems,
                    action: { label: t("ok"), onClick: () => setMissingItems(null) },
                  }
                : null;

  if (superseded) {
    return (
      <div className="mx-auto flex w-full max-w-[36rem] flex-col gap-6 px-gutter pt-[clamp(1.5rem,8vh,5rem)] pb-12">
        <section data-card className="flex flex-col gap-6 rounded-lg bg-surface p-[clamp(1.5rem,4vw,2.5rem)] shadow-panel" aria-labelledby="superseded-title">
          <div className="flex flex-col gap-2">
            <h1 id="superseded-title" className="text-2xl">
              {t("supersededTitle")}
            </h1>
            <p className="text-ink-2">
              {t("supersededText")}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <a className={buttonVariants({ size: "lg" })} href={props.orgHref}>
              {t("backToOrg")}
            </a>
          </div>
        </section>
      </div>
    );
  }

  return (
    <LiveMeeting
      voiceId={props.voiceId}
      phase={phase}
      notice={notice}
      orgName={props.orgName}
      orgHref={props.orgHref}
      meetingHref={meeting && !props.privat ? `/orgs/${props.orgId}/mote/${meeting.id}` : null}
      title={meeting?.title ?? ""}
      shareTranscript={props.shareTranscript}
      startedAt={startedAt}
      elapsedMs={elapsedMs}
      docUrl={meeting?.docUrl ?? null}
      lastUpdatedAt={lastTickOkAt}
      updatedMinutesAgo={updatedMinutesAgo}
      partialText={partial}
      partialSpeaker={null}
      heard={heard}
      notesFailure={notesFailure}
      connection={connection}
      firstConnect={firstConnect}
      docPaused={docPaused}
      docPausedForening={docPausedForening}
      staleMinutes={staleMinutes}
      minutesLeft={minutesLeft}
      limitReason={limitReason}
      streamError={streamError}
      refusal={refusal}
      shareFailed={shareFailed}
      pendingRuns={pendingRuns}
      endFailed={endFailed}
      onRetryEnd={onRetryEnd}
      signedOutUnsent={signedOutUnsent}
      onEndWithoutUnsent={onEndWithoutUnsent}
      retryInSeconds={retryInSeconds}
      speakers={speakers}
      people={people}
      nameRound={nameRound}
      nameRoundBusy={nameRoundBusy}
      startError={startError}
      startErrorText={startErrorText}
      privat={
        props.privat
          ? {
              summaryHref: props.privat.summaryHref ?? (privatMeetingId.current ? `/privat/mote/${privatMeetingId.current}` : null),
              backLabel: props.privat.backLabel,
              endedHint: props.privat.endedHint,
            }
          : null
      }
      agenda={
        props.meeting === null && props.foretag ? (
          <div className="flex flex-col gap-6">
            <GroupPicker groups={props.foretag.groups} initialGroupId={props.foretag.initialGroupId} event={props.foretag.event ?? null} onChange={setForetagChoice} disabled={phase === "starting"} />
            {props.prepared && prepOffered && <PreparedStart prepared={props.prepared} on={usePrep} onChange={setUsePrep} disabled={phase === "starting"} />}
          </div>
        ) : props.meeting === null && props.privat ? (
          <ContextPicker
            contexts={props.privat.contexts ?? []}
            initialId={props.privat.initialContextId ?? null}
            create={props.privat.createContext ?? (async () => ({ ok: false, message: tPicker("failed") }))}
            onChange={setPrivatChoice}
            disabled={phase === "starting"}
          />
        ) : props.meeting === null && props.docless ? (
          <div className="flex flex-col gap-6">
            {props.groups && (
              <GroupPicker
                space="forening"
                groups={props.groups.groups}
                initialGroupId={props.groups.initialGroupId}
                event={null}
                onChange={setGroupChoice}
                disabled={phase === "starting"}
              />
            )}
            {props.prepared && prepOffered && <PreparedStart prepared={props.prepared} on={usePrep} onChange={setUsePrep} disabled={phase === "starting"} />}
            <DoclessStartNote eventTitle={props.calendarEvent?.title ?? null} />
          </div>
        ) : props.meeting === null ? (
          <div className="flex flex-col gap-6">
            {props.groups && (
              <GroupPicker
                space="forening"
                groups={props.groups.groups}
                initialGroupId={props.groups.initialGroupId}
                event={null}
                onChange={setGroupChoice}
                disabled={phase === "starting"}
              />
            )}
            {props.protocol && noDoc && <ProtocolChoice on onChange={onNoDocChange} reason={noDocReason} disabled={phase === "starting"} focusKey={noDocFlips} />}
            {agendaShown && (
              <div className={noDoc ? "hidden" : "contents"}>
                <AgendaStep
                  key={agendaKey}
                  orgId={props.orgId}
                  formats={props.formats ?? NO_FORMATS}
                  pickerEnabled={props.pickerEnabled ?? false}
                  shareTranscript={props.shareTranscript}
                  startWithNewDoc={agendaKey > 0}
                  initialFormat={keptFormat}
                  disabled={phase === "starting"}
                  onChange={setAgenda}
                  eventTitle={props.calendarEvent?.title ?? null}
                  onHumanDoc={props.protocol ? onHumanDoc : undefined}
                  footer={props.protocol ? <ProtocolSwitchRow on={false} onChange={onNoDocChange} disabled={phase === "starting"} focusKey={noDocFlips} /> : undefined}
                />
              </div>
            )}
          </div>
        ) : undefined
      }
      agendaConfirmed={props.meeting === null ? (props.foretag ? foretagChoice !== null : props.privat ? privatChoice !== null : props.docless ? !props.groups || groupChoice !== null : ((props.protocol && noDoc) || agenda?.confirmed === true) && (!props.groups || groupChoice !== null)) : true}
      agendaDoc={agenda?.agendaDocId && !(props.protocol && noDoc) ? { transcriptInDoc: agenda.transcriptInDoc } : null}
      onNewDocInstead={
        startError === "start-failed" && startErrorCode?.startsWith("agenda_")
          ? () => {
              setStartError(null);
              setStartErrorText(null);
              setStartErrorCode(null);
              setKeptFormat(agenda ? { formatProfileId: agenda.formatProfileId, formatKind: agenda.formatKind } : null);
              setAgenda(null);
              setAgendaKey((k) => k + 1);
            }
          : undefined
      }
      micLevel={micLevel}
      eventTitle={props.calendarEvent?.title ?? null}
      onMicCheck={tabCapture ? undefined : () => {
        setStartError(null);
        const cap = mic();
        if (!(cap instanceof MicCapture)) return;
        cap
          .check(setMicLevel)
          // Unticked while the mic was still opening: let go of it once it is open.
          .then(() => capture.current !== cap && cap.stop())
          .catch((e) => {
            if (capture.current !== cap) return;
            setMicLevel(null);
            setStartError(micProblem(e));
          });
        setMicLevel(0);
      }}
      onMicCheckStop={() => {
        capture.current?.stop();
        capture.current = null;
        setMicLevel(null);
      }}
      source={props.meeting === null ? source : undefined}
      onSourceChange={props.meeting === null ? onSourceChange : undefined}
      foretag={Boolean(props.foretag)}
      inviteGuests={props.meeting === null && !props.privat && !props.foretag && !groupChoice?.private ? { on: inviteGuests, onChange: setInviteGuests } : undefined}
      callReady={source !== "call" || (callSupport === "ok" ? callShared : micOnly)}
      callHint={callSupport === "ok" ? undefined : tCall("micOnlyFirst")}
      callSetup={
        <CallSetup
          support={callSupport}
          micOnly={micOnly}
          onMicOnly={() => setMicOnly(true)}
          shared={callShared}
          sharing={sharing}
          error={callError}
          levels={callLevels}
          onShare={onShare}
          disabled={phase === "starting"}
        />
      }
      resumeCall={meeting?.captureSource === "call" && callSupport === "ok"}
      busy={busy}
      autoStopped={autoStopped}
      onStart={onStart}
      onPause={() => {
        userPaused.current = true;
        pausedForCall.current = false;
        stream.current?.pause();
      }}
      onResume={() => {
        userPaused.current = false;
        pausedForCall.current = false;
        stream.current?.resume();
      }}
      onStop={onStop}
      answersLost={props.answersLost}
      tasks={tasks}
      tips={
        tipsAllowed
          ? { on: tipsOn, onToggle: setTipsOn, tips, onDismiss: (id: string) => setTips((all) => all.filter((x) => x.id !== id)) }
          : undefined
      }
      liveNotes={meeting ? { doc: meetingDoc.doc, people: meetingDoc.people, onEdit: meetingDoc.onEdit, untickable: meetingDoc.untickable } : undefined}
      protocolUntouched={protocolUntouched}
      askTasks={askTasks}
      onReLogin={reLogin}
      onReconnectDrive={reconnectDrive}
      onAssignSpeaker={onAssignSpeaker}
      onSeparateSpeaker={(key) => void onSeparateSpeaker(key)}
      onVoiceOffSpeaker={(key, off) => void onVoiceOffSpeaker(key, off)}
      onNameRoundDone={onNameRoundDone}
      onNameRoundSkip={closeNameRound}
      onResumeMeeting={onResumeMeeting}
      connectedElsewhere={meeting?.connectedElsewhere ?? false}
      testPlayback={testPlayback}
      resumeLive={meeting?.status === "live"}
      // An abandoned meeting is already ended (its notes are final); only a live one can be ended here.
      onEndUnfinished={meeting?.status === "live" ? onEndUnfinished : undefined}
      onRetry={() => void stream.current?.retry()}
      onLeave={onLeave}
    />
  );
}

/**
 * The start screen of an org meeting (every org since PR D: the notes live in Simon Says): what
 * happens, said plainly, and the calendar event it starts from ("Starta" on the Nästa möte card),
 * as the Doc path's agenda step said it.
 */
function DoclessStartNote({ eventTitle }: { eventTitle: string | null }) {
  const t = useTranslations("live.notes");
  const tCal = useTranslations("calendar");
  return (
    // Plain text inside the consent card: a card here would be a box in a box.
    <section aria-labelledby="docless-start-title" className="flex flex-col gap-2">
      <h2 id="docless-start-title" className="text-lg tracking-[-0.02em]">
        {t("startTitle")}
      </h2>
      {eventTitle && <p className="font-medium wrap-anywhere">{tCal("fromCalendar", { title: eventTitle })}</p>}
      <p className="text-ink-2">{t("startText")}</p>
      <p className="text-sm text-ink-3">{t("startFormat")}</p>
    </section>
  );
}
