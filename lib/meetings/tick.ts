import "server-only";
import { alarmText, type NotesFailureKind } from "@/lib/notes/failure";
import { parseMeetingEvent } from "@/lib/calendar/events";
import Anthropic from "@anthropic-ai/sdk";
import type { OAuth2Client } from "google-auth-library";
import { propagateDone } from "@/lib/agenda/followup";
import { adoptedAgendaRanges, anchoredStarts, itemAt, newAgendaItems, normLabel, scanAgenda, type AgendaScan } from "@/lib/agenda/scan";
import { saveAgendaLabels } from "@/lib/dashboard/labels";
import { recordClaudeUsage } from "@/lib/db/claude-usage";
import { logEvent } from "@/lib/db/events";
import type { AgendaOutlineItem, ItemRole, MeetingRow, MeetingStatus, NoteItemRow, PersonRow } from "@/lib/db/types";
import { closeElSession, dayUsd } from "@/lib/db/usage";
import { expandCopies, planFormatRender, withoutOwnLines } from "@/lib/docs/format-render";
import {
  currentItems,
  diffHumanEdits,
  itemRangeName,
  itemSpan,
  readNotesTab,
  renderItems,
  suggestedItems,
  toNotesItem,
  type NotesTab,
} from "@/lib/docs/notes";
import type { FormatProfile } from "@/lib/formats/schema";
import { FORMAT_NAMES } from "@/lib/formats/standard";
import { profileFor } from "@/lib/formats/store";
import type { AgendaContext } from "@/lib/notes/agenda-prompt";
import { ownerLabel, resolveOwner, soleOwner } from "@/lib/people/roles";
import { testPeople, usesTestPeople } from "@/lib/testmeeting/fixture";
import { appendTranscript, formatTimestamp, type TranscriptLine } from "@/lib/docs/transcript";
import { getEnv } from "@/lib/env";
import { getGoogleAuth, GoogleAuthLostError } from "@/lib/google/client";
import { orgDriveAccount, orgDriveClient } from "@/lib/google/drive-account";
import { exportMeetingToGoogle } from "@/lib/export/google";
import { doclessRows, doclessState, isDocless, outlineAnchors } from "@/lib/privat/docless";
import { retryDelayMs, sleep } from "@/lib/google/docs";
import { defaultMailer, type Mailer } from "@/lib/mail";
import { updateNotes, type NotesClient, type UpdateNotesInput, type UpdateNotesResult } from "@/lib/notes/engine";
import type { NotesItem } from "@/lib/notes/schema";
import { labelVoices, NO_VOICES, type MeetingVoices } from "@/lib/voice/lines";
import { planTopicRender, topicsFromDoc, virtualRows, type TopicRenderPlan } from "@/lib/docs/topic-render";
import { ENKEL } from "@/lib/formats/standard";
import { TOPIC_LABELS_KEY, isAppTopicMeeting, isTopicDoc, nextTopicLabels, storedTopicLabels, storedTopics, type Topic } from "@/lib/notes/topics";
import { knownTopics, saveTopicOutline, topicDesired, topicHeader, topicOwnLines, topicRangesAfterRender } from "@/lib/meetings/topic-tick";
import { isGuess, pickName, VOICE_OVER_HUMAN, type ChannelName, type PickedName, type VoiceName } from "@/lib/voice/precedence";
import { channelName, labelChannels, type Channel } from "@/lib/voice/channel";
import { loadCallPeople } from "@/lib/names/channels";
import { loadMeetingVoices } from "@/lib/voice/read";
import { extractNames } from "@/lib/names/extract";
import { pendingNameRounds, runNameRound, type ExtractFn } from "@/lib/names/round";
import { applySmartNames, loadSuggestions, withSuggestions } from "@/lib/names/smart";
import { autoEndStatus, lastSeenMs, presence, PRESENCE_GRACE_SEC } from "@/lib/meetings/presence";
import { resolveSpeaker, type SpeakerMapRow } from "@/lib/segments/resolve";
import { addToIndex, segmentKey, type SegmentSource, type SourceIndex } from "@/lib/notes/sources";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { heldDriftSegments } from "@/lib/segments/drift-fix";
import { sendPendingSummaries, trySendMeetingSummaries } from "@/lib/summaries/send";
import { summarizeMeeting, type SummarizeMeetingFn } from "@/lib/summaries/ai";
import { applyTaskAnswers, parseTaskAnswers, taskMode, withDueDates, type TaskAnswer } from "@/lib/notes/tasks";
import { withInferredOwners, type InferredOwner } from "@/lib/notes/owner-speech";
import { inLegacyCheckinSpan, isLegacyCheckin, LEGACY_CHECKIN_PLACEHOLDER, legacyCheckinSpan } from "@/lib/meetings/legacy-checkin";

// Server-driven notes ticks (Task 10). One tick, under a per-meeting lease:
//   assign tick_no to new segments → read notes tab → diff human edits → Claude (updateNotes)
//   → read + diff again → guarded render with the header (retries on revision conflicts)
//   → append the transcript (a separate write: it bumps the revision) → bookkeeping → event.
// Transcript blocks sent to Claude are built from segments by tick_no with raw speaker labels
// `S<session>-<label>`, so a block's bytes never change once sent; names go in speakerNames.

export const TICK_TARGET_SEC = 45;
export const TICK_FLOOR_SEC = 30;
/** Cache lookback window: never more new transcript blocks in one Claude call. */
export const MAX_NEW_BLOCKS = 20;
export const CONFLICT_RETRIES = 4;
export const ALARM_AFTER_FAILED = 3;
/** Default time an end may take (Ruling 27): a route has maxDuration 300 s. */
export const END_BUDGET_MS = 240_000;
/** End attempts (the end itself + cron retries) before ending without a final pass, with an alarm. */
export const MAX_END_ATTEMPTS = 3;
/** Final passes per end attempt: a second one only for segments that arrived during the first. */
const MAX_FINAL_PASSES = 2;
/** Don't start a final-tick attempt with less time than this before the deadline. */
const MIN_ATTEMPT_MS = 20_000;
/** Don't call Claude with less time than this before the deadline (the pass runs without it). */
const MIN_CLAUDE_MS = 30_000;
/** Claude timeout for a normal tick (the engine's default client: 90 s, 1 retry). */
const CLAUDE_TIMEOUT_MS = 90_000;
/** The cron stops starting work with less time than this left of its budget. */
const SWEEP_MIN_LEFT_MS = 60_000;
/** Name round (Task 11) inside a tick: Claude timeout (measured ≈ 2–3 s), and the time it needs left. */
const NAME_ROUND_TIMEOUT_MS = 30_000;
const NAME_ROUND_MIN_LEFT_MS = 75_000;

/** `not_found`: no such meeting. `busy`: not run (lease held, too soon, or not live for a normal tick). */
export type TickResult = "ok" | "busy" | "doc_paused" | "conflict" | "failed" | "not_found";

/** Everything outside the database a tick talks to; tests replace these. */
export interface TickDeps {
  getAuth(userId: string): Promise<OAuth2Client>;
  /** 0070: the förening's Drive account that made the Doc (default orgDriveClient: lost or replaced throws). */
  getOrgAuth?(orgId: string, driveAccountSub: string): Promise<OAuth2Client>;
  readNotes(auth: OAuth2Client, meeting: MeetingRow): Promise<NotesTab>;
  render: typeof renderItems;
  appendTranscript: typeof appendTranscript;
  /** `timeoutMs`: one attempt with that timeout (deadline-bound final passes); else the engine's client. */
  updateNotes(input: UpdateNotesInput, opts?: { timeoutMs?: number }): Promise<UpdateNotesResult>;
  /** The name round's Claude call (lib/names/extract). */
  extractNames: ExtractFn;
  mailer: Mailer;
  now(): Date;
  sleep(ms: number): Promise<void>;
  random(): number;
  /** Agenda labels for the org dashboard (0028); best effort, never throws. */
  saveAgendaLabels: typeof saveAgendaLabels;
  /** The structured summary's Claude call at the end (0085, lib/summaries/ai.ts). */
  summarizeMeeting?: SummarizeMeetingFn;
  /** "Spara i Google Docs" (0094): the one export at the end (lib/export/google.ts); never throws for Google. */
  exportToGoogle?(meetingId: string, opts?: { deadlineAt?: Date }): Promise<unknown>;
}

function defaultDeps(): TickDeps {
  return {
    getAuth: getGoogleAuth,
    getOrgAuth: orgDriveClient,
    readNotes: (auth, m) => readNotesTab(auth, m.doc_id, m.notes_tab_id),
    render: renderItems,
    appendTranscript,
    updateNotes: (input, opts) =>
      updateNotes(
        // Agent tasks (0065) are parked unless AGENT_TASKS_ENABLED=1.
        { ...input, agentTasks: getEnv().AGENT_TASKS_ENABLED },
        opts?.timeoutMs
          ? { client: new Anthropic({ apiKey: getEnv().ANTHROPIC_API_KEY, timeout: opts.timeoutMs, maxRetries: 0 }) as unknown as NotesClient }
          : {},
      ),
    extractNames,
    mailer: defaultMailer(),
    now: () => new Date(),
    sleep,
    random: Math.random,
    saveAgendaLabels,
    summarizeMeeting: summarizeMeeting(),
    exportToGoogle: (meetingId, opts) => exportMeetingToGoogle(meetingId, undefined, opts),
  };
}

// ---------------------------------------------------------------------------------------------
// Pure helpers

/** HH:mm in Europe/Stockholm (the server runs in UTC). */
export function stockholmTime(at: Date): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Stockholm",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(at);
}

/** The header line: v1's "LIVE" title line, or the format layout's status line in the notes section. */
export const liveHeader = (now: Date, layout: "v1" | "format" = "v1") =>
  layout === "format" ? `Simon Says antecknar live · uppdaterad ${stockholmTime(now)}` : `LIVE · uppdaterad ${stockholmTime(now)}`;
export const endedHeader = (endedAt: Date, layout: "v1" | "format" = "v1") =>
  layout === "format" ? `Simon Says · avslutat ${stockholmTime(endedAt)}` : `Avslutat ${stockholmTime(endedAt)}`;

/**
 * The header line with the matched calendar event's title in front (todo #14, meetings.calendar_event):
 * "Styrelsemöte · Simon Says antecknar live · uppdaterad 18:05". Unchanged without an event.
 */
export function headerWithEvent(header: string, calendarEvent: unknown): string {
  const title = parseMeetingEvent(calendarEvent)?.title;
  return title ? `${title} · ${header}` : header;
}

/** A normal tick is due once the last one started at least TICK_TARGET_SEC ago. */
export function tickDue(lastTickAt: string | null, now: Date, minSec = TICK_TARGET_SEC): boolean {
  return lastTickAt === null || now.getTime() - new Date(lastTickAt).getTime() >= minSec * 1000;
}

export interface SegmentRead {
  el_session_id: string;
  segment_index: number;
  run_index: number;
  speaker: string;
  text: string;
  start_ms: number;
  tick_no: number | null;
  transcript_written_at: string | null;
  /** Röster (0081): the line's length and browser time, to match it with a recognised voice. */
  end_ms?: number;
  wall_start_at?: string | null;
  /** A video call's side of the line (0097): "mic" (the person recording) or "tab" (the others). */
  channel?: Channel | null;
}

export interface SessionRead {
  id: string;
  started_at: string;
}

export type SpeakerRead = SpeakerMapRow & {
  el_session_id: string;
  needs_confirm?: boolean;
  named_by?: "human" | "round" | "intro" | null;
  split?: boolean;
  voice_off?: boolean;
  /** Being addressed (0098, lib/names/smart.ts): a suggestion only, never a fact. */
  suggested_name?: string | null;
  suggested_person_id?: string | null;
};

/** Session → 1-based number in start order (stable: sessions only get added later). */
function sessionNumbers(sessions: SessionRead[]): Map<string, number> {
  const sorted = [...sessions].sort((a, b) => a.started_at.localeCompare(b.started_at) || a.id.localeCompare(b.id));
  return new Map(sorted.map((s, i) => [s.id, i + 1]));
}

function sortSegments(segments: SegmentRead[], numbers: Map<string, number>): SegmentRead[] {
  return [...segments].sort(
    (a, b) =>
      (a.tick_no ?? 0) - (b.tick_no ?? 0) ||
      a.start_ms - b.start_ms ||
      (numbers.get(a.el_session_id) ?? 0) - (numbers.get(b.el_session_id) ?? 0) ||
      a.segment_index - b.segment_index ||
      a.run_index - b.run_index,
  );
}

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ").trim();

function resolver(sessions: SessionRead[], speakers: SpeakerRead[], enrolled: Set<string> = new Set()) {
  const numbers = sessionNumbers(sessions);
  const bySession = new Map<string, SpeakerRead[]>();
  for (const s of speakers) bySession.set(s.el_session_id, [...(bySession.get(s.el_session_id) ?? []), s]);
  const label = (sessionId: string, raw: string) => `S${numbers.get(sessionId) ?? 0}-${raw}`;
  const resolve = (sessionId: string, raw: string) => resolveSpeaker(bySession.get(sessionId) ?? [], raw);
  /**
   * The name of a label (through merges) by the precedence of lib/voice/precedence.ts: a person's
   * naming, a call side (0097), a recognised voice, the name round, a voice suggestion. Without
   * voices or sides: exactly the label's speaker_map name, as before Röster.
   */
  const pick = (sessionId: string, raw: string, voice?: VoiceName | null, side?: ChannelName | null): PickedName => {
    const res = resolve(sessionId, raw);
    const row = (bySession.get(sessionId) ?? []).find((r) => r.speaker_label === res.label);
    const named = res.displayName !== res.label;
    return pickName(
      {
        name: named ? res.displayName : null,
        namedBy: row?.named_by ?? null,
        needsConfirm: Boolean(row?.needs_confirm),
        personId: res.personId,
        split: row?.split === true,
        voiceOff: row?.voice_off === true,
        enrolled: Boolean(named && res.personId && enrolled.has(res.personId)),
        suggestion: row?.suggested_name ? { name: row.suggested_name, personId: row.suggested_person_id ?? null } : null,
      },
      voice,
      side,
    );
  };
  return { numbers, label, resolve, pick };
}

/** A line's key, as voice matches are stored by (lib/voice/lines.ts). */
const lineKey = (s: SegmentRead) => `${s.el_session_id}:${s.segment_index}:${s.run_index}`;

/** One voice per resolved label (`<session>::<label>`), where one voice holds most of its talk. */
function labelVoiceMap(segments: SegmentRead[], r: ReturnType<typeof resolver>, voices: MeetingVoices) {
  if (!voices.lines.size) return new Map<string, VoiceName>();
  return labelVoices(segments.filter((s) => s.tick_no !== null), voices, (s) => `${s.el_session_id}::${r.resolve(s.el_session_id, (s as SegmentRead).speaker).label}`);
}

/**
 * A video call (0097): each line's side as a ChannelName (its own, else its label's), and the
 * label's own. `own` is null for a line without a side of its own. Room meetings: always null.
 */
function sideNames(segments: SegmentRead[], r: ReturnType<typeof resolver>, voices: MeetingVoices) {
  const call = voices.call;
  const labelKey = (s: SegmentRead) => `${s.el_session_id}::${r.resolve(s.el_session_id, s.speaker).label}`;
  const labels = call ? labelChannels(segments.filter((s) => s.tick_no !== null && s.speaker !== "unknown"), labelKey) : new Map<string, Channel>();
  const label = (s: SegmentRead): ChannelName | null => (call ? channelName(call, s.el_session_id, labels.get(labelKey(s))) : null);
  const own = (s: SegmentRead): ChannelName | null => (call ? channelName(call, s.el_session_id, s.channel) : null);
  return { label, own, labelSide: (s: SegmentRead) => labels.get(labelKey(s)) ?? null };
}

/**
 * Claude's transcript blocks (one per tick_no, oldest first; lines `[HH:MM:SS] S<n>-<raw>: text`)
 * and the speaker-name map `S<n>-<raw>` → display name for labels that resolve (through merges)
 * to a named speaker. Only segments with a tick_no count.
 *
 * `hidden` (LEGACY, lib/meetings/legacy-checkin.ts): an old meeting's stored Må-runda window. Each
 * run of lines inside it becomes one `[HH:MM:SS] –: [Må-runda — utelämnad]` line, the bytes such a
 * meeting already sent before the removal, so every tick keeps its block and nothing said there
 * reaches the notes engine. Never a source.
 */
export function buildTranscript(
  segments: SegmentRead[],
  sessions: SessionRead[],
  speakers: SpeakerRead[],
  voices: MeetingVoices = NO_VOICES,
  hidden: { fromMs: number; toMs: number } | null = null,
): { blocks: string[]; speakerNames: Record<string, string>; sources: SegmentSource[][] } {
  const r = resolver(sessions, speakers, voices.enrolled);
  const byLabel = labelVoiceMap(segments, r, voices);
  const sides = sideNames(segments, r, voices);
  // 0097: a label with a line on the other side of the call gets no name from its own side here
  // (Claude's map is per label): each line's own side names it through a time range instead.
  const mixed = new Set<string>();
  for (const s of segments) {
    const side = s.tick_no !== null ? sides.labelSide(s) : null;
    if (side && s.channel && s.channel !== side) mixed.add(`${s.el_session_id}::${r.resolve(s.el_session_id, s.speaker).label}`);
  }
  // Röster: lines whose recognised voice differs from their label's name. Sent blocks never change
  // (prompt cache), so these go to the speaker-name map as time ranges: `S1-speaker_3 00:12:31–00:12:58`.
  const overrides: { label: string; name: string; from: number; to: number }[] = [];
  const byTick = new Map<number, string[]>();
  // 0069: the lines of each block, the moments Claude may cite.
  const srcByTick = new Map<number, SegmentSource[]>();
  const speakerNames: Record<string, string> = {};
  const sorted = sortSegments(segments, r.numbers);
  /** Ticks whose last line so far is a LEGACY Må-runda placeholder (one per run). */
  const inHidden = new Set<number>();
  for (const s of sorted) {
    if (s.tick_no === null) continue;
    if (inLegacyCheckinSpan(hidden, s.start_ms)) {
      if (!inHidden.has(s.tick_no)) {
        byTick.set(s.tick_no, [...(byTick.get(s.tick_no) ?? []), `[${formatTimestamp(s.start_ms)}] –: ${LEGACY_CHECKIN_PLACEHOLDER}`]);
        inHidden.add(s.tick_no);
      }
      continue;
    }
    inHidden.delete(s.tick_no);
    const label = r.label(s.el_session_id, s.speaker);
    const lines = byTick.get(s.tick_no) ?? [];
    lines.push(`[${formatTimestamp(s.start_ms)}] ${label}: ${oneLine(s.text)}`);
    byTick.set(s.tick_no, lines);
    srcByTick.set(s.tick_no, [...(srcByTick.get(s.tick_no) ?? []), { key: segmentKey(s), startMs: s.start_ms }]);
    const resolvedLabel = r.resolve(s.el_session_id, s.speaker).label;
    const key = `${s.el_session_id}::${resolvedLabel}`;
    const labelSide = sides.label(s);
    // A mixed label gets nothing from its side (its lines name themselves).
    const labelPickSide = labelSide && mixed.has(key) ? null : labelSide;
    const labelPick = r.pick(s.el_session_id, s.speaker, byLabel.get(key), labelPickSide);
    if (labelPick.name !== null && !isGuess(labelPick)) speakerNames[label] = labelPick.name;
    const lineVoice = voices.lines.get(lineKey(s));
    const lineSide = sides.own(s);
    if (lineVoice || lineSide) {
      const linePick = r.pick(s.el_session_id, s.speaker, lineVoice ?? null, lineSide ?? labelPickSide);
      if ((linePick.source === "voice" || (linePick.source === "channel" && !linePick.needsConfirm)) && linePick.name && linePick.name !== speakerNames[label]) {
        const last = overrides[overrides.length - 1];
        if (last && last.label === label && last.name === linePick.name) last.to = s.start_ms;
        else overrides.push({ label, name: linePick.name, from: s.start_ms, to: s.start_ms });
      }
    }
  }
  for (const o of overrides) speakerNames[`${o.label} ${formatTimestamp(o.from)}–${formatTimestamp(o.to)}`] = o.name;
  const ticks = [...byTick.keys()].sort((a, b) => a - b);
  return { blocks: ticks.map((t) => byTick.get(t)!.join("\n")), speakerNames, sources: ticks.map((t) => srcByTick.get(t) ?? []) };
}

/**
 * The assigned segments not written to the Doc yet, in transcript order, that may be written now.
 * Drift guard (0088): `held` names segments (`${el_session_id}:${segment_index}`) waiting to be
 * re-heard in the meeting's language; the transcript stops before the first of them, so the Doc
 * gets the fixed text and keeps its order. A segment with runs on both sides of the cut waits whole.
 */
export function transcriptWritable(segments: SegmentRead[], sessions: SessionRead[], held: ReadonlySet<string> = new Set()): SegmentRead[] {
  const pending = sortSegments(segments, sessionNumbers(sessions)).filter((s) => s.tick_no !== null && s.transcript_written_at === null);
  if (!held.size) return pending;
  const segKey = (s: SegmentRead) => `${s.el_session_id}:${s.segment_index}`;
  const cut = pending.findIndex((s) => held.has(segKey(s)));
  if (cut < 0) return pending;
  const later = new Set(pending.slice(cut).map(segKey));
  return pending.slice(0, cut).filter((s) => !later.has(segKey(s)));
}

/** A transcript line with who said it, as far as the names are known (Taltid, task owners). */
export interface SpokenLine extends TranscriptLine {
  /** The segment's key (`<el_session_id>:<segment_index>:<run_index>`, lib/notes/sources.ts). */
  key: string;
  /** Meeting-relative end; the start when the segment has no end. */
  endMs: number;
  /** The line has a name (`speaker` is not a label). */
  named: boolean;
  personId: string | null;
  /**
   * Who said it is certain: a person's naming of the label, a clear self-introduction, a confirmed name-round name, or the
   * line's own voice at ≥ VOICE_OVER_HUMAN; never a whole label's voice, a 70–84 match or a
   * suggestion, and never when the line's own recognised voice names someone else.
   */
  certain: boolean;
}

/**
 * The lines of transcriptLines with who said them: the same names, by the same precedence
 * (lib/voice/precedence.ts) as the Doc and the notes.
 */
export function spokenLines(
  segments: SegmentRead[],
  sessions: SessionRead[],
  speakers: SpeakerRead[],
  voices: MeetingVoices = NO_VOICES,
  held: ReadonlySet<string> = new Set(),
): SpokenLine[] {
  const r = resolver(sessions, speakers, voices.enrolled);
  const byLabel = labelVoiceMap(segments, r, voices);
  const sides = sideNames(segments, r, voices);
  return transcriptWritable(segments, sessions, held).map((s) => {
    const resolved = r.resolve(s.el_session_id, s.speaker);
    // The line's own voice first, else its label's (Röster); without voices: the label's name.
    const own = voices.lines.get(lineKey(s));
    const voice = own ?? byLabel.get(`${s.el_session_id}::${resolved.label}`);
    // A call's side (0097): the line's own, else its label's.
    const ownSide = sides.own(s);
    const p = r.pick(s.el_session_id, s.speaker, voice, ownSide ?? sides.label(s));
    const name = p.name !== null && !isGuess(p) ? p.name : null;
    const sameAsOwn = !own || own.level !== "match" || (own.personId && p.personId ? own.personId === p.personId : own.name === name);
    const certain =
      name !== null &&
      sameAsOwn &&
      (p.source === "human" ||
        // A call's side is certain only from the line's own side, never from its label's.
        (p.source === "channel" && !p.needsConfirm && ownSide?.who != null) ||
        (p.source === "round" && !p.needsConfirm) ||
        // A clear self-introduction by this label (lib/names/cues.ts).
        p.source === "intro" ||
        (p.source === "voice" && own !== undefined && own.level === "match" && own.confidence >= VOICE_OVER_HUMAN));
    return {
      speaker: name ?? r.label(s.el_session_id, resolved.label),
      atMs: s.start_ms,
      text: s.text,
      key: lineKey(s),
      endMs: Math.max(s.start_ms, Number(s.end_ms ?? s.start_ms)),
      named: name !== null,
      personId: name !== null ? p.personId : null,
      certain,
    };
  });
}

/** Doc transcript lines for assigned segments not written yet: display name if known, else `S<n>-<label>`. */
export function transcriptLines(
  segments: SegmentRead[],
  sessions: SessionRead[],
  speakers: SpeakerRead[],
  voices: MeetingVoices = NO_VOICES,
  held: ReadonlySet<string> = new Set(),
): TranscriptLine[] {
  return spokenLines(segments, sessions, speakers, voices, held).map((l) => ({ speaker: l.speaker, atMs: l.atMs, text: l.text }));
}

/** The blocks for one Claude call: everything already sent plus at most MAX_NEW_BLOCKS new ones. */
export function blocksForCall(blocks: string[], sentTick: number): string[] {
  return blocks.slice(0, Math.min(blocks.length, Math.max(0, sentTick) + MAX_NEW_BLOCKS));
}

/**
 * Ruling 17: a "now" row whose range no longer covers its whole line (an edge character deleted
 * and retyped lands outside the range) can never be written again. Retire it: drop the row, so
 * its line stays as human text and Claude makes a new "now" item with a new id.
 */
export function retireFrozenNow(tab: NotesTab, rows: NoteItemRow[]): NoteItemRow[] {
  return rows.filter((row) => {
    if (row.section !== "now" || !row.range_name || row.locked || row.deleted_by_human) return true;
    const span = itemSpan(tab, row.range_name);
    return !span || span.rangeText === span.paraText;
  });
}

export interface ReadState {
  revisionId: string;
  /** Full notes-tab text (people's own lines included). */
  text: string;
  diff: ReturnType<typeof diffHumanEdits>;
  /** The service's own current items (not locked, not deleted). */
  items: NotesItem[];
}

/** Diff one read of the notes tab against the stored rows. */
export function readState(tab: NotesTab, rows: NoteItemRow[], opts: { cells?: boolean } = {}): ReadState {
  const kept = retireFrozenNow(tab, rows);
  const diff = diffHumanEdits(kept, currentItems(tab, kept), suggestedItems(tab, kept));
  return {
    revisionId: tab.revisionId,
    // v1 (`cells: false`) reads the body only, as before table cells were parsed (final review R2-M4).
    text: tab.paragraphs
      .filter((p) => opts.cells !== false || !p.inTable)
      .map((p) => p.text)
      .join(""),
    diff,
    items: diff.rows.filter((r) => !r.locked && !r.deleted_by_human).map(toNotesItem),
  };
}

/** What to render: Claude's items minus any a human locked or deleted since, plus the locked ones as they are. */
export function desiredItems(items: NotesItem[], diff: ReadState["diff"]): NotesItem[] {
  const off = new Set([...diff.locked.map((i) => i.id), ...diff.deletedIds]);
  return [...items.filter((i) => !off.has(i.id)), ...diff.locked];
}

// ---------------------------------------------------------------------------------------------
// Format layout (meeting formats A12): pure parts

/** Server rows of the format layout: never Claude's to write. */
export const ATTENDEES_ROW = "info-narvarande";
export const TID_ROW = "info-tid";

/**
 * The Närvarande text: every distinct named speaker (display name, through merges) in
 * first-heard order (earliest segment; ties by name), ", "-joined. Named speakers without a
 * segment come last, by name. "" when nobody is named (the row is then not rendered).
 */
export function attendeesText(speakers: SpeakerRead[], segments: SegmentRead[] = [], sessions: SessionRead[] = [], voices: MeetingVoices = NO_VOICES): string {
  const r = resolver(sessions, speakers, voices.enrolled);
  const byLabel = labelVoiceMap(segments, r, voices);
  const sides = sideNames(segments, r, voices);
  const first = new Map<string, number>();
  for (const s of segments) {
    if (s.tick_no === null) continue;
    const res = r.resolve(s.el_session_id, s.speaker);
    // A recognised voice was there (Röster), or a call's side (0097); a suggestion is not attendance.
    const p = r.pick(s.el_session_id, s.speaker, voices.lines.get(lineKey(s)) ?? byLabel.get(`${s.el_session_id}::${res.label}`), sides.own(s) ?? sides.label(s));
    if (p.name === null || isGuess(p)) continue;
    first.set(p.name, Math.min(first.get(p.name) ?? Infinity, s.start_ms));
  }
  for (const sp of speakers) {
    const res = r.resolve(sp.el_session_id, sp.speaker_label);
    if (res.displayName !== res.label && !first.has(res.displayName)) first.set(res.displayName, Infinity);
  }
  return [...first.entries()]
    .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0], "sv"))
    .map(([name]) => name)
    .join(", ");
}

/** `ag-*` keys of the anchor map that name a range, in numeric order. */
function agendaKeys(ranges: Record<string, unknown>): string[] {
  return Object.keys(ranges)
    .filter((k) => /^ag-\d+$/.test(k) && typeof ranges[k] === "string")
    .sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
}

/**
 * What the notes engine is told about the agenda Doc this tick (F4). Each stored `ag-*` anchor is
 * found through its named range (`ss-<meeting>-<key>`), and its label and human text come from
 * the scanned item that holds that range's paragraph; an anchor whose range is gone (or no longer
 * in an agenda item) is listed `gone`, without a label. Scan keys are only used for `newItems`
 * (items a human added, role topic). Anchors are in Doc order, gone ones last. `scan` must be of
 * `withoutOwnLines(tab, rows)`, so our own lines are not in the human text.
 */
export function agendaContext(
  tab: NotesTab,
  scan: AgendaScan,
  meeting: Pick<MeetingRow, "id" | "section_ranges" | "agenda_roles">,
  profile: FormatProfile,
  people: Pick<PersonRow, "name" | "role">[],
  newItems: { key: string; start: number }[] = [],
): AgendaContext {
  const ranges = (meeting.section_ranges ?? {}) as Record<string, unknown>;
  const roles = meeting.agenda_roles ?? {};
  const placed: (AgendaContext["anchors"][number] & { at: number })[] = [];
  for (const key of agendaKeys(ranges)) {
    const role: ItemRole = roles[key] ?? "topic";
    const span = itemSpan(tab, (ranges[key] as string | undefined) ?? itemRangeName(meeting.id, key));
    const item = span ? itemAt(scan, span.paraStart) : null;
    // LEGACY: what was typed under an old meeting's hidden Må-runda never reaches the engine.
    const humanText = item && !isLegacyCheckin(roles, key) ? item.humanText : "";
    placed.push(
      item
        ? { key, label: item.label, role, humanText, at: span!.paraStart }
        : { key, label: "", role, humanText: "", gone: true, at: Infinity },
    );
  }
  for (const n of newItems) {
    const item = itemAt(scan, n.start);
    if (item) placed.push({ key: n.key, label: item.label, role: "topic", humanText: item.humanText, at: n.start });
  }
  placed.sort((a, b) => a.at - b.at || Number(a.key.slice(3)) - Number(b.key.slice(3)));
  return {
    formatName: FORMAT_NAMES[profile.kind],
    decisionPrefix: profile.decisionPrefix,
    groupBy: profile.tasksSection?.groupBy ?? "person",
    numbering: profile.numbering,
    anchors: placed.map(({ at: _at, ...a }) => a),
    people: people.map((p) => ({ name: p.name, role: p.role ?? null })),
  };
}

/** A row the server writes itself (info cells) or a tasks-section copy: not Claude's. */
export const isServerItem = (id: string) => id.startsWith("info-") || id.endsWith("-t");

/** Claude's share of the items (and of the locked ones): no server rows, no `-t` copies. */
export const claudeItems = (items: NotesItem[]) => items.filter((i) => !isServerItem(i.id) && !i.copyOf);

/**
 * The format layout's render list: Claude's items (minus any locked or deleted since, plus the
 * locked ones, as v1), the server rows not locked or deleted by a human, then the tasks-section
 * copies (expandCopies). Every row we own that should stay must be in it, every tick: the
 * planner removes owned rows that are missing.
 */
export function formatDesired(items: NotesItem[], diff: ReadState["diff"], server: NotesItem[], profile: FormatProfile): NotesItem[] {
  const off = new Set([...diff.locked.map((i) => i.id), ...diff.deletedIds]);
  return expandCopies([...desiredItems(items, diff), ...server.filter((i) => !off.has(i.id))], diff.rows, profile);
}

/**
 * The server rows this tick: Närvarande (when someone is named), and on the final pass the
 * Tid cell "HH:mm–HH:mm" (only when the start wrote it: an `info-tid` row exists).
 */
export function serverItems(input: {
  attendees: string;
  tidRow: boolean;
  final: boolean;
  startedAt: Date;
  endedAt: Date;
}): NotesItem[] {
  const out: NotesItem[] = [];
  if (input.attendees) out.push({ id: ATTENDEES_ROW, section: "attendees", text: input.attendees, anchor: "info.narvarande" });
  if (input.final && input.tidRow) {
    out.push({ id: TID_ROW, section: "note", text: `${stockholmTime(input.startedAt)}–${stockholmTime(input.endedAt)}`, anchor: "info.tid" });
  }
  return out;
}

/**
 * New agenda items of a later read keyed as Claude was told: an item with the label of one found
 * in the tick's first read keeps that key; any other gets a key after every key in use.
 *
 * Note: the match is by label only (the indices move between reads). Two new items with one
 * label, or an item renamed between the first read and the render read, can leave Claude's ag-N
 * pointing at no anchor (or the other item): the planner then drops that item for this tick and
 * Claude places it again on the next one (the new anchor is a stored key by then).
 */
export function rekeyNewItems(
  items: { key: string; start: number; end: number }[],
  scan: AgendaScan,
  told: { key: string; label: string }[],
  used: string[],
): { key: string; start: number; end: number }[] {
  const byLabel = new Map(told.map((t) => [normLabel(t.label), t.key]));
  const taken = new Set<string>();
  let max = Math.max(0, ...[...used, ...told.map((t) => t.key)].map((k) => Number(k.slice(3)) || 0));
  return items.map((i) => {
    const label = itemAt(scan, i.start)?.label;
    const known = label !== undefined ? byLabel.get(normLabel(label)) : undefined;
    if (known && !taken.has(known)) {
      taken.add(known);
      return { ...i, key: known };
    }
    return { ...i, key: `ag-${++max}` };
  });
}

/**
 * R-A6 with a human-edited primary: its tasks copy (`<id>-t`, still ours) keeps updating. Claude
 * gets the copy as an editable item under the primary's id and anchor (its own text, owner, due
 * and done); `proxied` are those primary ids, to be left out of `locked` and `deletedIds`.
 */
export function copyProxies(rows: NoteItemRow[]): { items: NotesItem[]; proxied: Set<string> } {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const items: NotesItem[] = [];
  for (const copy of rows) {
    if (!copy.copy_of || copy.locked || copy.deleted_by_human) continue;
    const primary = byId.get(copy.copy_of);
    if (!primary || !(primary.locked || primary.deleted_by_human)) continue;
    const { copyOf: _c, ...base } = toNotesItem(copy);
    items.push({ ...base, id: primary.id, ...(primary.anchor ? { anchor: primary.anchor } : {}) });
  }
  return { items, proxied: new Set(items.map((i) => i.id)) };
}

/** Claude's versions of proxied primaries back as their tasks copies (expandCopies' `given` branch renders them). */
export function unproxy(items: NotesItem[], proxied: Set<string>): NotesItem[] {
  return items.map((i) => (proxied.has(i.id) ? { ...i, id: `${i.id}-t`, anchor: "tasks", copyOf: i.id } : i));
}

// ---------------------------------------------------------------------------------------------
// Database

const db = () => supabaseAdmin();

function must<T>(what: string, res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data;
}

/** The förening's Drive account, when it is still the one that made the Doc and not lost: its updated_at. */
async function renewedOrgAccount(orgId: string, sub: string): Promise<{ updated_at: string } | null> {
  const account = await orgDriveAccount(orgId);
  return account && account.googleSub === sub && !account.lostAt ? { updated_at: account.updatedAt } : null;
}

async function loadMeeting(id: string): Promise<MeetingRow | null> {
  return must("tick: meeting", await db().from("meetings").select("*").eq("id", id).maybeSingle()) as MeetingRow | null;
}

async function updateMeeting(id: string, values: Record<string, unknown>): Promise<void> {
  must("tick: update meeting", await db().from("meetings").update(values).eq("id", id));
}

/** The agenda items in Doc order with their labels (0091), for the app's document headings. */
export function agendaOutline(agenda: Pick<AgendaContext, "anchors">): AgendaOutlineItem[] {
  return agenda.anchors.filter((a) => !a.gone && a.label.trim()).map((a) => ({ key: a.key, label: a.label.trim().slice(0, 300), role: a.role }));
}

/**
 * Store the outline when it changed (0091). Never fails the tick: the document then shows the last
 * one (or numbered items). The labels are never logged.
 */
async function saveOutline(meeting: MeetingRow, agenda: AgendaContext): Promise<void> {
  const outline = agendaOutline(agenda);
  if (JSON.stringify(outline) === JSON.stringify(meeting.agenda_outline ?? null)) return;
  try {
    const { error } = await db().from("meetings").update({ agenda_outline: outline }).eq("id", meeting.id);
    if (error) throw new Error(error.message);
    meeting.agenda_outline = outline;
  } catch (err) {
    console.error(`tick ${meeting.id}: agenda outline not saved: ${(err as Error).message}`.slice(0, 200));
  }
}

/**
 * The meeting's title (0048). Never fails the final pass: a failed write (e.g. the column not
 * migrated yet) only leaves the list showing the date. The title itself is never logged.
 */
async function saveTitle(id: string, title: string): Promise<void> {
  try {
    const { error } = await db().from("meetings").update({ title }).eq("id", id);
    if (error) console.error(`tick ${id}: saving the title failed: ${error.code ?? "error"}`);
  } catch (err) {
    console.error(`tick ${id}: saving the title failed: ${(err as Error)?.name ?? "error"}`);
  }
}

/** updateMeeting only while `leaseId` still holds the tick lease (like saveRows). False: it moved on, nothing written. */
async function updateMeetingLeased(id: string, leaseId: string, values: Record<string, unknown>): Promise<boolean> {
  const rows = must(
    "tick: update meeting (lease)",
    await db().from("meetings").update(values).eq("id", id).eq("tick_lease_id", leaseId).select("id"),
  ) as unknown[];
  return rows.length > 0;
}

/** Give every unassigned segment the next tick_no. Null when there was none. */
async function assignTick(meetingId: string): Promise<number | null> {
  const top = must(
    "tick: max tick",
    await db()
      .from("segments")
      .select("tick_no")
      .eq("meeting_id", meetingId)
      .not("tick_no", "is", null)
      .order("tick_no", { ascending: false })
      .limit(1),
  ) as { tick_no: number }[];
  const next = (top[0]?.tick_no ?? 0) + 1;
  const res = await db()
    .from("segments")
    .update({ tick_no: next }, { count: "exact" })
    .eq("meeting_id", meetingId)
    .is("tick_no", null);
  if (res.error) throw new Error(`tick: assign: ${res.error.message}`);
  return (res.count ?? 0) > 0 ? next : null;
}

/** `call`: a video call also reads each line's side (0097); a room meeting never needs the column. */
async function loadSegments(meetingId: string, call = false): Promise<SegmentRead[]> {
  const out: SegmentRead[] = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const rows = must(
      "tick: segments",
      await db()
        .from("segments")
        .select(`el_session_id, segment_index, run_index, speaker, text, start_ms, end_ms, tick_no, transcript_written_at, wall_start_at${call ? ", channel" : ""}`)
        .eq("meeting_id", meetingId)
        .not("tick_no", "is", null)
        .order("tick_no")
        .order("el_session_id")
        .order("segment_index")
        .order("run_index")
        .range(from, from + page - 1),
    ) as unknown as SegmentRead[];
    out.push(...rows.map((r) => ({ ...r, start_ms: Number(r.start_ms), end_ms: Number(r.end_ms ?? r.start_ms) })));
    if (rows.length < page) return out;
  }
}

/**
 * How the tick may use the transcript behind the notes.
 * - `shareTranscript` (0069): moments are shown only where the org shares its transcript (the ▶
 *   link's rule, transcript_visible()): otherwise no " (41:52)" is rendered and no time stored.
 * - `ownerSources`: Claude's cited lines are resolved into segment keys, the input of the final
 *   pass's owner check (0090). Where moments are shown, and in Privat (decided 2026-12-06): there
 *   the keys are used server-side only, for the owner decision; no time is kept (withoutMoments),
 *   so no ▶ moment is shown and transcript_visible() still refuses every Privat meeting. The
 *   space's owner (its only member) reads their own transcript as before (Sök, 0101_search.sql),
 *   never through these keys; nobody else does. A förening that keeps its transcript to itself
 *   resolves nothing, as before.
 */
export function transcriptUse(org: { share_transcript?: boolean | null; kind?: string | null } | null): { shareTranscript: boolean; ownerSources: boolean } {
  const shareTranscript = Boolean(org) && org!.share_transcript !== false && org!.kind !== "privat";
  return { shareTranscript, ownerSources: shareTranscript || org?.kind === "privat" };
}

/** Items without their moment's time (never rendered, never stored); the segment keys stay. */
export function withoutMoments<T extends { saidAtMs?: number }>(items: T[]): T[] {
  return items.map((i) => {
    if (i.saidAtMs === undefined) return i;
    const { saidAtMs: _drop, ...rest } = i;
    return rest as T;
  });
}

async function loadContext(meeting: MeetingRow) {
  const [segments, sessions, speakers, rows, org] = await Promise.all([
    loadSegments(meeting.id, meeting.capture_source === "call"),
    db().from("el_sessions").select("id, started_at").eq("meeting_id", meeting.id),
    db()
      .from("speaker_map")
      .select("el_session_id, speaker_label, display_name, person_id, merged_into_label, needs_confirm, named_by, split, voice_off")
      .eq("meeting_id", meeting.id),
    db().from("note_items").select("*").eq("meeting_id", meeting.id).order("section").order("position"),
    // "*": taskMode also reads the space kind once there is one (orgs.kind, Privat).
    db().from("orgs").select("*").eq("id", meeting.org_id).maybeSingle(),
  ]);
  const o = must("tick: org", org) as { share_transcript?: boolean; kind?: string } | null;
  const { shareTranscript, ownerSources } = transcriptUse(o);
  const noteRows = must("tick: note items", rows) as NoteItemRow[];
  // Röster (0081): recognised voices, if anyone in the meeting was recognised. A video call (0097):
  // who each side of the call is.
  const [heard, call] = await Promise.all([
    loadMeetingVoices(meeting.id, meeting.started_at, segments),
    meeting.capture_source === "call" ? loadCallPeople(meeting.id) : Promise.resolve(null),
  ]);
  const voices: MeetingVoices = call ? { ...heard, call } : heard;
  // Smart names (lib/names/smart.ts): clear self-introductions all meeting long, and suggestions
  // from being addressed. Free, never throws; a write → the names are read again.
  let speakerRows = must("tick: speakers", speakers) as SpeakerRead[];
  speakerRows = withSuggestions(speakerRows, await loadSuggestions(meeting.id));
  if (await applySmartNames(meeting, segments, speakerRows, { voices: { lines: heard.lines } })) {
    const again = await db()
      .from("speaker_map")
      .select("el_session_id, speaker_label, display_name, person_id, merged_into_label, needs_confirm, named_by, split, voice_off")
      .eq("meeting_id", meeting.id);
    if (!again.error) speakerRows = withSuggestions(again.data as SpeakerRead[], await loadSuggestions(meeting.id));
  }
  return {
    voices,
    segments,
    sessions: must("tick: sessions", sessions) as SessionRead[],
    speakers: speakerRows,
    rows: shareTranscript ? noteRows : noteRows.map((r) => (r.said_at_ms == null ? r : { ...r, said_at_ms: null })),
    shareTranscript,
    ownerSources,
    orgName: (must("tick: org", org) as { name: string } | null)?.name ?? "Organisationen",
    taskMode: taskMode(must("tick: org", org) as { require_task_fields?: boolean; kind?: string } | null),
  };
}

/**
 * Store the tick's note_items (upsert, drop the rest) atomically, only while `leaseId` is still
 * the meeting's tick lease (0020). False: the lease moved on to a newer tick; nothing written.
 */
async function saveRows(meetingId: string, leaseId: string, rows: NoteItemRow[]): Promise<boolean> {
  const saved = must(
    "tick: save notes",
    await db().rpc("save_note_rows", {
      p_meeting_id: meetingId,
      p_lease_id: leaseId,
      p_rows: rows.map(({ meeting_id: _m, ...r }) => r),
    }),
  );
  return saved === true;
}

const recordUsage = recordClaudeUsage;

/** The notes engine gave no usable answer; `kind` says why (lib/notes/failure.ts). */
class NotesEngineError extends Error {
  constructor(
    message: string,
    readonly kind: NotesFailureKind,
  ) {
    super(message);
    this.name = "NotesEngineError";
  }
}

async function alarmIfNeeded(meeting: MeetingRow, failed: number, deps: TickDeps, cause: NotesFailureKind): Promise<void> {
  if (failed < ALARM_AFTER_FAILED) return;
  const since = new Date(deps.now().getTime() - 3600_000).toISOString();
  const recent = must(
    "tick: alarm check",
    await db().from("meeting_events").select("id").eq("meeting_id", meeting.id).eq("kind", "alarm").gt("at", since).limit(1),
  ) as unknown[];
  if (recent.length) return; // once per meeting per hour
  // The cause in words (a usage limit says what to do), not "see meeting_events".
  const { subject, text } = alarmText(cause, failed, meeting);
  let sent = false;
  try {
    sent = await deps.mailer.send({ to: getEnv().ALARM_EMAIL, subject, text });
  } catch (e) {
    console.error(`tick: alarm mail failed: ${(e as Error).message}`);
  }
  await logEvent(meeting.id, "alarm", { failedTicks: failed, sent, cause });
}

const errorText = (e: unknown) => {
  const err = e as Error | undefined;
  return `${err?.name ?? "Error"}: ${String(err?.message ?? e).slice(0, 300)}`;
};

/**
 * Run the name round of every session that has speech and is due (any, on the final pass) and
 * has the time; never throws for a failed round. True while some session's round is still to
 * come (not due yet): the caller holds back the transcript append for this tick.
 */
async function nameRounds(meeting: MeetingRow, deps: TickDeps, final: boolean, deadlineAt?: Date): Promise<boolean> {
  let pending: Awaited<ReturnType<typeof pendingNameRounds>>;
  try {
    pending = await pendingNameRounds(meeting.id, deps.now());
  } catch (e) {
    console.error(`tick ${meeting.id}: name rounds: ${errorText(e)}`);
    return false; // never block the tick (or hold the transcript) over the name round
  }
  let hold = false;
  for (const p of pending) {
    if (!p.due && !final) {
      hold = true;
      continue;
    }
    const left = deadlineAt ? deadlineAt.getTime() - deps.now().getTime() : Infinity;
    if (left < NAME_ROUND_MIN_LEFT_MS) continue;
    await runNameRound(meeting, p.sessionId, {
      extract: deps.extractNames,
      timeoutMs: Math.min(NAME_ROUND_TIMEOUT_MS, left - (NAME_ROUND_MIN_LEFT_MS - NAME_ROUND_TIMEOUT_MS)),
    });
  }
  return hold;
}

/**
 * A format meeting's profile and the org's people (owner labels, owner ids, Claude's people list).
 * An agenda Testmöte uses the fixture's fictional people instead, and never reads people rows
 * (Ruling 38); their ids are not stored (see the save below).
 */
async function loadFormat(meeting: MeetingRow): Promise<{ profile: FormatProfile; people: PersonRow[] }> {
  if (usesTestPeople(meeting)) return { profile: await profileFor(meeting), people: testPeople(meeting.org_id) };
  const [profile, people] = await Promise.all([
    profileFor(meeting),
    db().from("people").select("id, org_id, name, member_user_id, role").eq("org_id", meeting.org_id),
  ]);
  return { profile, people: must("tick: people", people) as PersonRow[] };
}

/**
 * Rows to save with `owner_person_id` resolved from the owner text (people of the org); a carried
 * row keeps the id it was carried with, a row without an owner has none.
 */
export function withOwnerIds(rows: NoteItemRow[], people: PersonRow[]): NoteItemRow[] {
  return rows.map((r) => {
    if (r.carried_from_id != null) return r;
    // One owner link only: a shared owner text links nobody (soleOwner, security review L1).
    const id = r.owner ? (soleOwner(r.owner, people)?.id ?? null) : null;
    return (r.owner_person_id ?? null) === id ? r : { ...r, owner_person_id: id };
  });
}

// ---------------------------------------------------------------------------------------------
// The tick

/**
 * 0090: mark the owners this final pass set from their own words (owner_inferred = owner), on the
 * task and its tasks-section copy, only where the saved owner is still that name. Best effort:
 * the owner itself is already saved; without the mark it just isn't hinted as inferred.
 */
async function markInferred(meetingId: string, inferred: InferredOwner[]): Promise<void> {
  for (const x of inferred) {
    const { error } = await db()
      .from("note_items")
      .update({ owner_inferred: x.owner })
      .eq("meeting_id", meetingId)
      .in("id", [x.id, `${x.id}-t`])
      .eq("owner", x.owner);
    if (error) console.error(`tick ${meetingId}: owner_inferred: ${error.message}`.slice(0, 200));
  }
}

/**
 * One notes tick under the meeting's lease. `final` (the end pass): no interval floor, Claude
 * may tidy up, header `Avslutat HH:mm` (from ended_at). A non-final tick needs a live meeting
 * and ≥ TICK_FLOOR_SEC since the last attempt, else 'busy' (not run). Claude is skipped under
 * KILL_SWITCH or the daily dollar cap (the Doc still gets the header and the transcript), and
 * when less than MIN_CLAUDE_MS is left before `deadlineAt`; with a deadline the Claude call
 * gets one attempt with a timeout that ends before it.
 */
export async function runTick(
  meetingId: string,
  opts: { final?: boolean; deadlineAt?: Date } = {},
  overrides: Partial<TickDeps> = {},
): Promise<TickResult> {
  const deps = { ...defaultDeps(), ...overrides };
  const final = opts.final ?? false;
  const claim = (
    must(
      "tick: lease",
      await db().rpc("claim_tick_lease", { p_meeting_id: meetingId, p_min_interval_secs: final ? 0 : TICK_FLOOR_SEC }),
    ) as { result: string; lease_id: string | null }[]
  )[0];
  if (claim?.result === "not_found") return "not_found";
  if (claim?.result !== "ok" || !claim.lease_id) return "busy";
  const leaseId = claim.lease_id;

  let meeting: MeetingRow | null = null;
  let assigned: number | null = null;
  let answered = false;
  try {
    meeting = await loadMeeting(meetingId);
    if (!meeting) return "not_found";
    if (!final && meeting.status !== "live") return "busy";
    // A Privat recording without a Doc (0045) never talks to Google: no auth, the rows are the notes.
    const docless = isDocless(meeting);
    const orgSub = docless ? null : (meeting.drive_account_sub ?? null);
    if (!meeting.started_by && !docless && !orgSub) throw new GoogleAuthLostError("(deleted user)", "meeting has no starter");
    // Auth first: a lost grant leaves the segments untouched. A Doc the förening's Drive account
    // made is only ever written through that account (0070): lost or replaced pauses it.
    const auth = docless
      ? null!
      : orgSub
        ? await (deps.getOrgAuth ?? orgDriveClient)(meeting.org_id, orgSub)
        : await deps.getAuth(meeting.started_by!);

    assigned = await assignTick(meetingId);
    const env = getEnv();
    const spendOk = !env.KILL_SWITCH && (await dayUsd()) < env.GLOBAL_DAILY_USD;
    // Name rounds first, so this tick's transcript lines and speakerNames already have the names.
    const holdTranscript = spendOk ? await nameRounds(meeting, deps, final, opts.deadlineAt) : false;
    const ctx = await loadContext(meeting);
    // A docless meeting is flat v1 (an org meeting from before PR D, a Privat recording from before
    // privat-topics), topic-led (Standard since PR D, Privat since: isAppTopicMeeting) or in a
    // template's format (layout "format").
    const layout = meeting.layout ?? "v1";
    const appTopics = isAppTopicMeeting(meeting);
    const left = () => (opts.deadlineAt ? opts.deadlineAt.getTime() - deps.now().getTime() : Infinity);

    // Format layout (A12): read the Doc first; the agenda shapes the input.
    let fmt: {
      profile: FormatProfile;
      people: PersonRow[];
      /** Null: no Doc (PR D), the outline is the agenda. */
      tab: NotesTab | null;
      agenda: AgendaContext;
      fresh: { key: string; start: number; end: number; label: string }[];
      /** Primaries whose (unlocked) tasks copy Claude edits under the primary's id (R-A6). */
      proxied: Set<string>;
    } | null = null;
    const sentTick = meeting.notes_sent_tick ?? 0;
    if (layout === "format" && docless) {
      // No Doc (PR D): the template's items as set at the start, never scanned or anchored.
      const { profile, people } = await loadFormat(meeting);
      const agenda: AgendaContext = {
        formatName: FORMAT_NAMES[profile.kind],
        decisionPrefix: profile.decisionPrefix,
        groupBy: profile.tasksSection?.groupBy ?? "person",
        numbering: profile.numbering,
        anchors: outlineAnchors(meeting),
        people: people.map((p) => ({ name: p.name, role: p.role ?? null })),
      };
      fmt = { profile, people, tab: null, agenda, fresh: [], proxied: new Set() };
    } else if (layout === "format") {
      const { profile, people } = await loadFormat(meeting);
      const tab = await deps.readNotes(auth, meeting);
      // Our ag-* ranges the map lost (a render went through, storing the map did not): adopt them.
      const adopted = adoptedAgendaRanges(tab, meeting.section_ranges ?? {}, meeting.id);
      if (Object.keys(adopted).length) {
        const section_ranges = { ...meeting.section_ranges, ...adopted };
        const agenda_roles = { ...Object.fromEntries(Object.keys(adopted).map((k) => [k, "topic" as const])), ...meeting.agenda_roles };
        if (!(await updateMeetingLeased(meetingId, leaseId, { section_ranges, agenda_roles }))) return "busy";
        meeting.section_ranges = section_ranges;
        meeting.agenda_roles = agenda_roles;
      }
      // Items from the anchors, the mode fixed at the start; the scan only adds new items (R1-I1).
      const scan = scanAgenda(withoutOwnLines(tab, ctx.rows), profile, { anchors: anchoredStarts(tab, meeting.section_ranges ?? {}, meeting.id) });
      const fresh = newAgendaItems(scan, tab, meeting.section_ranges ?? {}, meeting.id).map((n) => ({ ...n, label: itemAt(scan, n.start)?.label ?? "" }));
      const agenda = agendaContext(tab, scan, meeting, profile, people, fresh);
      fmt = { profile, people, tab, agenda, fresh, proxied: new Set() };
      await saveOutline(meeting, agenda);
    }

    const { blocks, speakerNames, sources } = buildTranscript(ctx.segments, ctx.sessions, ctx.speakers, ctx.voices, legacyCheckinSpan(meeting.checkin_window));
    const timeLeft = left();
    const claudeAllowed = timeLeft >= MIN_CLAUDE_MS && spendOk;
    // Standard, topic-led (lib/notes/topics.ts): a v1 Doc with topic headings. Old v1 Docs and Doc-less meetings are not.
    const topicDoc = !docless && layout === "v1" && isTopicDoc(meeting);
    const status = final ? endedHeader(meeting.ended_at ? new Date(meeting.ended_at) : deps.now(), layout) : liveHeader(deps.now(), layout);
    const header = headerWithEvent(topicDoc ? topicHeader(meeting.started_at, status) : status, meeting.calendar_event);

    // read → diff → Claude
    const v1Tab = !fmt && !docless ? await deps.readNotes(auth, meeting) : null;
    let topics: Topic[] | undefined;
    if (topicDoc && v1Tab) {
      // Our topic headings the map lost (a render went through, storing the map did not): adopt them.
      const adopted = adoptedAgendaRanges(v1Tab, meeting.section_ranges ?? {}, meeting.id);
      if (Object.keys(adopted).length) {
        const section_ranges = { ...meeting.section_ranges, ...adopted };
        if (!(await updateMeetingLeased(meetingId, leaseId, { section_ranges }))) return "busy";
        meeting.section_ranges = section_ranges;
      }
      topics = topicsFromDoc(v1Tab, meeting.section_ranges ?? {}, ctx.rows);
    }
    // An app topic meeting (PR D): its topics are stored, not read from headings.
    if (appTopics) topics = storedTopics(meeting.section_ranges, ctx.rows);
    const topicMode = topicDoc || appTopics;
    const first = docless
      ? doclessState(ctx.rows)
      : fmt
        ? readState(fmt.tab!, ctx.rows)
        : readState(v1Tab!, ctx.rows, { cells: false });
    let items = topicMode ? claudeItems(first.items) : first.items;
    if (fmt) {
      const proxies = copyProxies(first.diff.rows);
      fmt.proxied = proxies.proxied;
      items = [...claudeItems(first.items), ...proxies.items];
    }
    let out: UpdateNotesResult | null = null;
    let claudeFailed = false;
    const send = blocksForCall(blocks, sentTick);
    // 0069: Claude may cite only the lines it is sent in this call. Privat: for the owner check only (transcriptUse).
    const sourceIndex = ctx.ownerSources
      ? sources.slice(0, send.length).reduce<SourceIndex>((index, lines) => addToIndex(index, lines), new Map())
      : undefined;
    // Claude only with something new to read (or the final pass over a non-empty transcript).
    if (claudeAllowed && send.length > 0 && (final || send.length > sentTick)) {
      out = await deps.updateNotes(
        fmt
          ? {
              orgName: ctx.orgName,
              transcriptBlocks: send,
              speakerNames,
              notesTabText: first.text,
              items,
              locked: claudeItems(first.diff.locked).filter((i) => !fmt.proxied.has(i.id)),
              deletedIds: first.diff.deletedIds.filter((id) => !fmt.proxied.has(id)),
              final,
              nextId: meeting.notes_next_id ?? undefined,
              agenda: fmt.agenda,
              sources: sourceIndex,
              // F3: our own lines as rendered ("– " prefix and all) are not human text.
              ownLines: first.diff.rows
                .filter((r) => !r.locked && !r.deleted_by_human && r.last_rendered_text)
                .map((r) => r.last_rendered_text!),
            }
          : {
        orgName: ctx.orgName,
        transcriptBlocks: send,
        speakerNames,
        notesTabText: first.text,
        items: topicMode ? items : first.items,
        locked: topicMode ? claudeItems(first.diff.locked) : first.diff.locked,
        deletedIds: first.diff.deletedIds,
        final,
        nextId: meeting.notes_next_id ?? undefined,
        sources: sourceIndex,
        ...(topicMode ? { topics: topics ?? [], ownLines: topicOwnLines(first.diff.rows, topics ?? []) } : {}),
        },
        Number.isFinite(timeLeft) ? { timeoutMs: Math.min(CLAUDE_TIMEOUT_MS, timeLeft - 20_000) } : undefined,
      );
      // The call came back (even as a refusal, max_tokens or malformed output): its blocks count
      // as sent, so they aren't resent forever. Health-wise any non-answer is a failed tick (B1).
      answered = out.stopReason !== "error";
      claudeFailed = out.failure !== null;
      // Spent tokens and handed-out ids count whatever happens to the write.
      await recordUsage(meeting.org_id, out.usage);
      await updateMeeting(meetingId, {
        notes_next_id: out.nextId,
        ...(answered ? { notes_sent_tick: Math.max(sentTick, send.length) } : {}),
      });
      // The final pass names the meeting (0048); a retry without a title keeps the stored one.
      if (final && out.title) await saveTitle(meetingId, out.title);
      // A transcript nobody else may read (Privat): the cited lines stay keys for the owner check, never a time.
      if (answered) items = ctx.shareTranscript ? out.items : withoutMoments(out.items);
      if (answered && topicMode && out.topics) topics = out.topics;
    }
    // The Avsluta dialog's Vem / När / Klart när, after Claude's tidy-up: a person's answer wins.
    if (final) items = applyTaskAnswers(items, parseTaskAnswers(meeting.task_answers));
    // 0090: a task still without an owner gets the certain speaker of its own first-person line
    // ("jag bokar lokalen"), before the last render, so the Doc, the rows and the summary agree.
    let inferred: InferredOwner[] = [];
    if (final) {
      const every = ctx.segments.map((s) => ({ ...s, transcript_written_at: null }));
      ({ items, inferred } = withInferredOwners(items, spokenLines(every, ctx.sessions, ctx.speakers, ctx.voices)));
    }

    // Final pass that had to skip Claude although transcript was unsent (time or spend caps).
    const finalWithoutClaude = final && out === null && send.length > sentTick;

    // read + diff again right before writing; on a revision conflict wait, re-read, retry.
    // After a Claude error only the final pass still writes (unchanged items, `Avslutat` header).
    let notes: "ok" | "conflict" | "skipped" = "skipped";
    let anchorsAdded = 0;
    if (docless && (!claudeFailed || final)) {
      // The database is the "Doc": store the items, no conflicts possible.
      let rows: NoteItemRow[];
      if (fmt) {
        // A template's format without a Doc (PR D): the same render list as the Doc writer's
        // (Claude's items, Närvarande, the tasks-section copies), stored as the format writer stores them.
        const server = serverItems({
          attendees: attendeesText(ctx.speakers, ctx.segments, ctx.sessions, ctx.voices),
          tidRow: ctx.rows.some((r) => r.id === TID_ROW),
          final,
          startedAt: new Date(meeting.started_at),
          endedAt: meeting.ended_at ? new Date(meeting.ended_at) : deps.now(),
        });
        const desired = formatDesired(unproxy(items, fmt.proxied), first.diff, server, fmt.profile);
        rows = withDueDates(doclessRows(meetingId, first.diff.rows, desired, { format: true }), meeting.started_at);
        rows = withOwnerIds(rows, usesTestPeople(meeting) ? [] : fmt.people);
      } else if (appTopics) {
        // Standard without a Doc (PR D): as a topic Doc's render list, every line under its topic.
        rows = withDueDates(doclessRows(meetingId, first.diff.rows, topicDesired(items, first.diff), { format: true }), meeting.started_at);
      } else {
        rows = doclessRows(meetingId, first.diff.rows, desiredItems(items, first.diff));
      }
      if (appTopics) {
        // The topics' labels first (the rows point at their keys), under our lease.
        const labels = nextTopicLabels(storedTopicLabels(meeting.section_ranges), topics ?? []);
        if (labels) {
          const section_ranges = { ...(meeting.section_ranges ?? {}), [TOPIC_LABELS_KEY]: labels };
          if (!(await updateMeetingLeased(meetingId, leaseId, { section_ranges }))) {
            console.warn(`tick ${meetingId}: lease ${leaseId} moved on; not saving topics or notes rows`);
            return "busy";
          }
          meeting.section_ranges = section_ranges as MeetingRow["section_ranges"];
        }
      }
      if (!(await saveRows(meetingId, leaseId, rows))) {
        console.warn(`tick ${meetingId}: lease ${leaseId} moved on; not saving notes rows`);
        return "busy";
      }
      if (appTopics) {
        await saveTopicOutline(meeting as MeetingRow & { agenda_outline?: unknown }, (topics ?? []).filter((t) => !t.gone), rows, (agenda_outline) =>
          db().from("meetings").update({ agenda_outline }).eq("id", meetingId),
        );
      }
      await markInferred(meetingId, inferred);
      if (fmt) {
        // "Från förra veckan": a carried task done here is done at its source (same org and is_test).
        try {
          await propagateDone(rows, meeting.org_id, meeting.is_test ?? false);
        } catch (e) {
          console.error(`tick ${meetingId}: propagate done: ${errorText(e)}`);
        }
      }
      notes = "ok";
    } else if (!claudeFailed || final) {
      const target: MeetingRow = { ...meeting };
      // Format layout: the server rows, the same for every attempt.
      const server = fmt
        ? serverItems({
            attendees: attendeesText(ctx.speakers, ctx.segments, ctx.sessions, ctx.voices),
            tidRow: ctx.rows.some((r) => r.id === TID_ROW),
            final,
            startedAt: new Date(meeting.started_at),
            endedAt: meeting.ended_at ? new Date(meeting.ended_at) : deps.now(),
          })
        : [];
      for (let attempt = 0; attempt <= CONFLICT_RETRIES; attempt++) {
        if (attempt > 0) await deps.sleep(retryDelayMs(deps.random));
        const tab = await deps.readNotes(auth, target);
        const st = readState(tab, ctx.rows);
        let newAnchors: { key: string; start: number; end: number }[] = [];
        let newLabels: { key: string; label: string }[] = [];
        let res: Awaited<ReturnType<TickDeps["render"]>>;
        let topicPlan: TopicRenderPlan | null = null;
        const renderTopics = topicDoc ? knownTopics(topicsFromDoc(tab, meeting.section_ranges ?? {}, st.diff.rows), topics) : [];
        if (fmt) {
          const ranges = meeting.section_ranges ?? {};
          const scan = scanAgenda(withoutOwnLines(tab, st.diff.rows), fmt.profile, { anchors: anchoredStarts(tab, ranges, meetingId) });
          newAnchors = rekeyNewItems(newAgendaItems(scan, tab, ranges, meetingId), scan, fmt.fresh, agendaKeys(ranges));
          newLabels = newAnchors.map((a) => ({ key: a.key, label: itemAt(scan, a.start)?.label ?? "" }));
          const groupBy = fmt.profile.tasksSection?.groupBy ?? "person";
          const people = fmt.people;
          const desired = formatDesired(unproxy(items, fmt.proxied), st.diff, server, fmt.profile);
          res = await deps.render(auth, target, st.diff.rows, desired, st.revisionId, header, {
            plan: planFormatRender,
            profile: fmt.profile,
            ownerLabel: (owner: string) => ownerLabel(resolveOwner(owner, people), owner, groupBy),
            newAnchors,
          });
        } else if (topicDoc) {
          res = await deps.render(auth, target, st.diff.rows, topicDesired(items, st.diff), st.revisionId, header, {
            plan: (m, t, r, d, o) => (topicPlan = planTopicRender(m, t, r, d, { ...o, topics: renderTopics })),
            profile: ENKEL,
            // A topic Doc names the person: "☐ Anna Berg: …".
            ownerLabel: (owner: string) => owner,
          });
        } else {
          res = await deps.render(auth, target, st.diff.rows, desiredItems(items, st.diff), st.revisionId, header);
        }
        if (res.status === "ok") {
          // Deadlines as days ("fredag" → the Friday after the meeting), for overdue marks later.
          let rows = withDueDates(res.rows, meeting.started_at);
          if (fmt) {
            if (newAnchors.length) {
              // The ranges exist in the Doc now: store them (role topic, F5) under our lease. Lost
              // lease: the newer tick adopts them from the Doc (adoptedAgendaRanges).
              const stored = await updateMeetingLeased(meetingId, leaseId, {
                section_ranges: { ...meeting.section_ranges, ...Object.fromEntries(newAnchors.map((a) => [a.key, itemRangeName(meetingId, a.key)])) },
                agenda_roles: { ...meeting.agenda_roles, ...Object.fromEntries(newAnchors.map((a) => [a.key, "topic"])) },
              });
              if (!stored) {
                console.warn(`tick ${meetingId}: lease ${leaseId} moved on; not saving anchors or notes rows`);
                return "busy";
              }
              anchorsAdded = newAnchors.length;
              if (!meeting.is_test) await deps.saveAgendaLabels(meetingId, meeting.org_id, newLabels);
            }
            // Test people are not people rows: an agenda Testmöte stores no owner ids.
            rows = withOwnerIds(rows, usesTestPeople(meeting) ? [] : fmt.people);
          }
          if (topicDoc) {
            rows = virtualRows(rows, st.diff.rows);
            const written = (topicPlan as TopicRenderPlan | null)?.newTopics ?? [];
            // The headings written, and each live heading's last label (a deleted one is never written again).
            const section_ranges = topicRangesAfterRender(meeting.section_ranges, written, renderTopics);
            if (section_ranges) {
              // The headings exist in the Doc now: store their ranges under our lease (lost: adopted next tick).
              if (!(await updateMeetingLeased(meetingId, leaseId, { section_ranges }))) {
                console.warn(`tick ${meetingId}: lease ${leaseId} moved on; not saving topics or notes rows`);
                return "busy";
              }
              meeting.section_ranges = section_ranges;
              anchorsAdded = written.length;
            }
          }
          if (!(await saveRows(meetingId, leaseId, rows))) {
            // A newer tick holds the lease now (ours expired): it owns the rows and the transcript.
            console.warn(`tick ${meetingId}: lease ${leaseId} moved on; not saving notes rows`);
            return "busy";
          }
          if (res.headerRendered !== null) await updateMeeting(meetingId, { header_rendered: res.headerRendered });
          if (topicDoc) {
            await saveTopicOutline(meeting as MeetingRow & { agenda_outline?: unknown }, renderTopics, rows, (agenda_outline) =>
              db().from("meetings").update({ agenda_outline }).eq("id", meetingId),
            );
          }
          await markInferred(meetingId, inferred);
          if (fmt) {
            // "Från förra veckan": a carried task done here is done at its source (same org and is_test).
            try {
              await propagateDone(rows, meeting.org_id, meeting.is_test ?? false);
            } catch (e) {
              console.error(`tick ${meetingId}: propagate done: ${errorText(e)}`);
            }
          }
          notes = "ok";
          break;
        }
        if (res.status === "skipped") {
          // Nothing written, nothing saved (rows stay as they were): not a conflict to retry.
          notes = "skipped";
          break;
        }
        notes = "conflict";
      }
      if (notes === "conflict") await logEvent(meetingId, "tick_conflict", { tick: assigned, attempts: CONFLICT_RETRIES + 1 });
    }

    // Transcript after the notes write (it bumps the Doc revision). Held back while a session's
    // name round is still to come, so its first lines are written with names, not labels.
    if (!docless && meeting.transcript_tab_id && !holdTranscript) {
      // Drift guard (0088): lines being re-heard wait (at most ~2 min), unless this is the last write.
      const held = final ? new Set<string>() : await heldDriftSegments(meetingId, deps.now());
      const lines = transcriptLines(ctx.segments, ctx.sessions, ctx.speakers, ctx.voices, held);
      if (lines.length) {
        await deps.appendTranscript(auth, meeting.doc_id, meeting.transcript_tab_id, lines);
        if (!held.size) {
          const maxTick = Math.max(...ctx.segments.map((s) => s.tick_no ?? 0));
          must(
            "tick: mark written",
            await db()
              .from("segments")
              .update({ transcript_written_at: new Date().toISOString() })
              .eq("meeting_id", meetingId)
              .is("transcript_written_at", null)
              .not("tick_no", "is", null)
              .lte("tick_no", maxTick),
          );
        } else {
          // Only what was written (whole segments, see transcriptWritable), per session.
          const written = transcriptWritable(ctx.segments, ctx.sessions, held);
          const bySession = new Map<string, number[]>();
          for (const s of written) bySession.set(s.el_session_id, [...new Set([...(bySession.get(s.el_session_id) ?? []), s.segment_index])]);
          const at = new Date().toISOString();
          for (const [sessionId, indexes] of bySession) {
            must(
              "tick: mark written",
              await db()
                .from("segments")
                .update({ transcript_written_at: at })
                .eq("meeting_id", meetingId)
                .eq("el_session_id", sessionId)
                .in("segment_index", indexes)
                .is("transcript_written_at", null)
                .not("tick_no", "is", null),
            );
          }
        }
      }
    }

    if (claudeFailed) {
      throw new NotesEngineError(
        out?.failure === "error" ? "notes engine request failed" : `notes engine: no usable answer (${out?.failure})`,
        out?.failure === "error" ? (out.errorKind ?? "other") : "other",
      );
    }
    if (notes === "conflict") {
      await updateMeeting(meetingId, { doc_paused_at: null });
      return "conflict";
    }
    await updateMeeting(meetingId, { last_tick_ok_at: new Date().toISOString(), failed_ticks: 0, doc_paused_at: null });
    await logEvent(meetingId, finalWithoutClaude ? "final_without_claude" : "tick_ok", {
      tick: assigned,
      final,
      claude: out !== null,
      ops: out?.ops.length ?? 0,
      dropped: out?.dropped ?? 0,
      stopReason: out?.stopReason ?? null,
      usd: out?.usage.usd ?? 0,
      ...(fmt || topicDoc ? { anchorsAdded } : {}),
      // The topic the notes were on ("now"): the live page's "Hittills" is the trail of these.
      now: items.find((i) => i.section === "now")?.text?.slice(0, 200) ?? null,
    });
    return "ok";
  } catch (err) {
    if (assigned !== null && !answered) {
      // Never sent to Claude: give the number back, so failed ticks don't pile up blocks.
      await db().from("segments").update({ tick_no: null }).eq("meeting_id", meetingId).eq("tick_no", assigned);
    }
    if (err instanceof GoogleAuthLostError && !(meeting && isDocless(meeting))) {
      await updateMeeting(meetingId, { doc_paused_at: new Date().toISOString() });
      await logEvent(meetingId, "doc_paused", { final });
      return "doc_paused";
    }
    console.error(`tick ${meetingId} failed: ${errorText(err)}`);
    const failed = (meeting?.failed_ticks ?? 0) + 1;
    // What kind of failure, for the live page ("the AI's monthly limit is reached") and the alarm.
    // Only the Claude call's own error says "usage limit": a Docs quota or any other failure is "other".
    const cause: NotesFailureKind = err instanceof NotesEngineError ? err.kind : "other";
    try {
      await updateMeeting(meetingId, { failed_ticks: failed });
      await logEvent(meetingId, "tick_failed", { final, error: errorText(err), cause });
      if (meeting) await alarmIfNeeded(meeting, failed, deps, cause);
    } catch (e) {
      console.error(`tick ${meetingId}: failure bookkeeping: ${(e as Error).message}`);
    }
    return "failed";
  } finally {
    // Only our own lease: one that expired and was claimed by another tick stays.
    const { error } = await db()
      .from("meetings")
      .update({ tick_lease_until: null, tick_lease_id: null })
      .eq("id", meetingId)
      .eq("tick_lease_id", leaseId);
    if (error) console.error(`tick ${meetingId}: lease release: ${error.message}`);
  }
}

/**
 * Tick if one is due (live, not paused, ≥ 45 s since the last, KILL_SWITCH off, daily dollar
 * cap not reached). Never throws: safe inside `after()` in a route.
 */
export async function maybeTick(
  meetingId: string,
  overrides: Partial<TickDeps> = {},
  opts: { deadlineAt?: Date } = {},
): Promise<void> {
  try {
    const env = getEnv();
    if (env.KILL_SWITCH) return;
    const m = must(
      "maybeTick",
      await db().from("meetings").select("status, last_tick_at, doc_paused_at").eq("id", meetingId).maybeSingle(),
    ) as Pick<MeetingRow, "status" | "last_tick_at" | "doc_paused_at"> | null;
    if (!m || m.status !== "live" || m.doc_paused_at) return;
    if (!tickDue(m.last_tick_at, (overrides.now ?? (() => new Date()))())) return;
    if ((await dayUsd()) >= env.GLOBAL_DAILY_USD) return;
    await runTick(meetingId, { final: false, deadlineAt: opts.deadlineAt }, overrides);
  } catch (e) {
    console.error(`maybeTick ${meetingId}: ${errorText(e)}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Ending

async function closeOpenSessions(meetingId: string): Promise<void> {
  const open = must(
    "end: sessions",
    await db().from("el_sessions").select("id").eq("meeting_id", meetingId).is("closed_at", null),
  ) as { id: string }[];
  for (const s of open) await closeElSession(s.id);
}

async function hasUnassigned(meetingId: string): Promise<boolean> {
  const rows = must(
    "end: unassigned",
    await db().from("segments").select("segment_index").eq("meeting_id", meetingId).is("tick_no", null).limit(1),
  ) as unknown[];
  return rows.length > 0;
}

/** `done`: the meeting reached its final status. `pending`: still `ending`, the cron retries. */
export type FinishResult = "done" | "pending" | "locked" | "not_found";

/**
 * One end attempt for a meeting in `ending` (Ruling 27), all before `deadlineAt` (default
 * now + END_BUDGET_MS): close its ElevenLabs sessions (books usage), then final passes —
 * waiting while a running tick holds the lease, a second pass if segments arrived during the
 * first. The status becomes `end_status` only after a final pass returned ok (or doc_paused:
 * the cron's resume writes the final pass once Google works again). Otherwise it stays
 * `ending` and the cron retries; after MAX_END_ATTEMPTS it ends anyway with an alarm.
 * `locked`: another end attempt is running. Never throws once the attempt is claimed.
 */
export async function finishMeeting(
  meetingId: string,
  opts: { deadlineAt?: Date; deps?: Partial<TickDeps> } = {},
): Promise<FinishResult> {
  const deps = { ...defaultDeps(), ...opts.deps };
  const deadline = opts.deadlineAt ?? new Date(deps.now().getTime() + END_BUDGET_MS);
  const left = () => deadline.getTime() - deps.now().getTime();

  const row = must(
    "end: read",
    await db().from("meetings").select("status, end_status, end_attempts, end_lease_until").eq("id", meetingId).maybeSingle(),
  ) as { status: MeetingStatus; end_status: "done" | "abandoned" | null; end_attempts: number; end_lease_until: string | null } | null;
  if (!row) return "not_found";
  if (row.status !== "ending") return "done";
  if (row.end_lease_until && new Date(row.end_lease_until).getTime() > Date.now()) return "locked";
  // Optimistic claim on the attempt counter: of two concurrent attempts only one matches.
  const attempt = row.end_attempts + 1;
  const claimed = must(
    "end: claim attempt",
    await db()
      .from("meetings")
      .update({ end_attempts: attempt, end_lease_until: new Date(deadline.getTime() + 30_000).toISOString() })
      .eq("id", meetingId)
      .eq("status", "ending")
      .eq("end_attempts", row.end_attempts)
      .select("id"),
  ) as unknown[];
  if (!claimed.length) return "locked";

  const finalStatus = row.end_status ?? "done";
  let result: TickResult = "busy";
  let passes = 0;
  let success = false;
  try {
    await closeOpenSessions(meetingId);
    let failures = 0;
    while (left() > MIN_ATTEMPT_MS) {
      try {
        result = await runTick(meetingId, { final: true, deadlineAt: deadline }, opts.deps);
      } catch (e) {
        console.error(`end ${meetingId}: final tick: ${errorText(e)}`);
        result = "failed";
      }
      if (result === "not_found") return "not_found";
      if (result === "busy") {
        await deps.sleep(2000);
        continue;
      }
      if (result === "ok") {
        passes++;
        if (passes < MAX_FINAL_PASSES && (await hasUnassigned(meetingId))) continue;
        success = true;
        break;
      }
      if (result === "doc_paused") {
        success = true;
        break;
      }
      if (++failures >= 2) break; // conflict / failed twice: let the cron retry later
    }

    if (!success && attempt < MAX_END_ATTEMPTS) {
      console.warn(`end ${meetingId}: attempt ${attempt} without a final pass (${result}); the cron retries`);
      return "pending";
    }
    must(
      "end: status",
      await db().from("meetings").update({ status: finalStatus }).eq("id", meetingId).eq("status", "ending"),
    );
    await closeOpenSessions(meetingId);
    await logEvent(meetingId, finalStatus === "done" ? "ended" : "abandoned", {
      finalTick: result,
      passes,
      attempts: attempt,
      ...(success ? {} : { gaveUp: true }),
    });
    if (!success) {
      let sent = false;
      try {
        sent = await deps.mailer.send({
          to: getEnv().ALARM_EMAIL,
          subject: "Simon Says: mötet avslutades utan slutpass",
          text: `Mötet ${meetingId} avslutades efter ${attempt} försök utan slutpass (${result}).`,
        });
      } catch (e) {
        console.error(`end ${meetingId}: alarm mail failed: ${(e as Error).message}`);
      }
      await logEvent(meetingId, "alarm", { reason: "no_final_pass", attempts: attempt, finalTick: result, sent });
    }
    // "Spara i Google Docs" (0094), best effort: only when the org has it on (lib/export/google.ts
    // decides); a failure is stored for the page's "Försök igen" and never changes how it ended.
    if (finalStatus === "done" && deps.exportToGoogle) {
      try {
        await deps.exportToGoogle(meetingId, { deadlineAt: deadline });
      } catch (e) {
        console.error(`end ${meetingId}: google export: ${errorText(e)}`);
      }
    }
    // The summary e-mails (0037), best effort: never changes how the meeting ended. A Doc paused
    // at the end is skipped here; the cron sends once its final pass is written.
    if (finalStatus === "done" && !getEnv().KILL_SWITCH) await trySendMeetingSummaries(meetingId, { mailer: deps.mailer, now: deps.now, sleep: deps.sleep, summarizeMeeting: deps.summarizeMeeting }, { deadlineAt: deadline });
    return "done";
  } catch (e) {
    console.error(`end ${meetingId}: attempt ${attempt}: ${errorText(e)}`);
    return "pending";
  } finally {
    // Only our own attempt's lease: a later attempt (ours ran past it) holds a newer one.
    await db().from("meetings").update({ end_lease_until: null }).eq("id", meetingId).eq("end_attempts", attempt);
  }
}

/** Presence end: claim only while still no tab; `hadHeartbeat` as the sweep saw it. */
export interface StaleBefore {
  cutoff: () => Date;
  hadHeartbeat: boolean;
}

/** `ending`: the final pass didn't go through yet; the meeting stays `ending` and the cron retries. */
export type EndResult = "ended" | "ending" | "noop" | "not_found";

/**
 * End a meeting (the end route, the abandon sweep, Task T's test feeder). Atomically live →
 * ending (so ending twice is a no-op and no new tick starts), then one finishMeeting attempt
 * within `deadlineAt` (default now + END_BUDGET_MS). Safe inside `after()` in a
 * maxDuration-300 route with the default deadline; only a failing database read throws.
 */
export async function endMeeting(
  meetingId: string,
  opts: { abandon?: boolean; endedAt?: Date; staleBefore?: StaleBefore; deadlineAt?: Date; deps?: Partial<TickDeps> } = {},
): Promise<EndResult> {
  const claim = await claimEnd(meetingId, opts);
  if (claim !== "claimed") return claim;
  const result = await finishMeeting(meetingId, { deadlineAt: opts.deadlineAt, deps: opts.deps });
  return result === "done" ? "ended" : result === "not_found" ? "not_found" : "ending";
}

/**
 * The first half of endMeeting: atomically live → ending (with ended_at and the target status).
 * "noop" when it was not live (already ending or ended), "not_found" when it doesn't exist.
 * The end route claims at once and runs finishMeeting after the response (R1).
 */
export async function claimEnd(
  meetingId: string,
  opts: {
    abandon?: boolean;
    endedAt?: Date;
    staleBefore?: StaleBefore;
    deps?: Partial<TickDeps>;
    /** The Avsluta dialog's answers (concrete tasks), stored in the claim's own update (atomic). */
    taskAnswers?: TaskAnswer[];
  } = {},
): Promise<"claimed" | "noop" | "not_found"> {
  // `endedAt`: the presence end stamps when the last tab was heard from, not when the cron ran.
  const now = opts.endedAt ?? (opts.deps?.now ?? (() => new Date()))();
  let query = db()
      .from("meetings")
      .update({
        status: "ending",
        ended_at: now.toISOString(),
        end_status: opts.abandon ? "abandoned" : "done",
        end_attempts: 0,
        end_lease_until: null,
        ...(opts.taskAnswers?.length ? { task_answers: opts.taskAnswers } : {}),
      })
      .eq("id", meetingId)
      .eq("status", "live");
  if (opts.staleBefore) {
    // Presence end: only if still no tab, judged at the claim itself (review I1). A heartbeat
    // that landed after the sweep read its snapshot (a laptop waking up) keeps it live.
    // No heartbeat yet: it must still have none and have started before the cutoff.
    const cutoff = opts.staleBefore.cutoff().toISOString();
    query = opts.staleBefore.hadHeartbeat
      ? query.lt("last_heartbeat_at", cutoff)
      : query.is("last_heartbeat_at", null).lt("started_at", cutoff);
  }
  const claimed = must("end: claim", await query.select("id")) as { id: string }[];
  if (!claimed.length) {
    const exists = must("end: read", await db().from("meetings").select("id").eq("id", meetingId).maybeSingle());
    return exists ? "noop" : "not_found";
  }
  return "claimed";
}

/**
 * Avsluta answers for a meeting that was already ending when they arrived: another tab, the org
 * page or an automatic end claimed it first, or this same end's first POST timed out on the client
 * after the claim had stored them (a retry). True when they are stored now:
 * - every answer is already stored as sent (the retry): nothing to write;
 * - else, while no final pass has started (status `ending`, no live end lease), merged per task
 *   into what is stored (these answers win for their tasks), for the pending or cron-retried pass.
 * False: the final pass is running or done, so they were not saved (the page says so).
 */
export async function saveLateTaskAnswers(meetingId: string, answers: TaskAnswer[], now: Date = new Date()): Promise<boolean> {
  if (!answers.length) return true;
  const row = must("end: late answers", await db().from("meetings").select("task_answers").eq("id", meetingId).maybeSingle()) as {
    task_answers: unknown;
  } | null;
  const stored = parseTaskAnswers(row?.task_answers);
  const same = (a: TaskAnswer, b: TaskAnswer | undefined) => !!b && a.owner === b.owner && a.due === b.due && a.doneWhen === b.doneWhen;
  if (answers.every((a) => same(a, stored.find((s) => s.id === a.id)))) return true;
  const merged = [...stored.filter((s) => !answers.some((a) => a.id === s.id)), ...answers];
  // Two guarded updates (no lease, or an expired one) rather than one or-filter: each is atomic.
  const update = () => db().from("meetings").update({ task_answers: merged }).eq("id", meetingId).eq("status", "ending");
  const free = must("end: late answers", await update().is("end_lease_until", null).select("id")) as { id: string }[];
  if (free.length) return true;
  const expired = must("end: late answers", await update().lt("end_lease_until", now.toISOString()).select("id")) as { id: string }[];
  return expired.length > 0;
}

// ---------------------------------------------------------------------------------------------
// Cron

export interface SweepSummary {
  sessionsClosed: number;
  /** Ended because no tab was connected for PRESENCE_GRACE_SEC (status done, like Avsluta). */
  autoEnded: number;
  /** The same, but nothing was ever said: abandoned (a false start). */
  abandoned: number;
  finished: number;
  resumed: number;
  caughtUp: number;
  /** Meetings whose summary e-mails the sweep handled (0037). */
  summaries: number;
}

/**
 * The cron (every 5 min): close expired ElevenLabs sessions; retry the end of meetings still
 * `ending` (Ruling 27); end live meetings no tab has been connected to for PRESENCE_GRACE_SEC
 * (lib/meetings/presence.ts): the normal end (final pass, done) when anything was said,
 * abandoned when nothing was; resume paused Docs whose owner signed in again; tick live meetings with
 * segments left unticked. Every step runs within one deadline (`budgetMs`, default 250 s of the
 * route's 300 s) and no new work starts with less than a minute left. `orgId` limits the
 * meeting steps to one org (tests).
 */
export async function finalizeSweep(
  opts: { deps?: Partial<TickDeps>; orgId?: string; budgetMs?: number } = {},
): Promise<SweepSummary> {
  const deps = { ...defaultDeps(), ...opts.deps };
  const deadlineAt = new Date(deps.now().getTime() + (opts.budgetMs ?? 250_000));
  const left = () => deadlineAt.getTime() - deps.now().getTime() > SWEEP_MIN_LEFT_MS;
  const env = getEnv();
  const summary: SweepSummary = { sessionsClosed: 0, autoEnded: 0, abandoned: 0, finished: 0, resumed: 0, caughtUp: 0, summaries: 0 };
  const scoped = <T extends { org_id: string }>(rows: T[]) => (opts.orgId ? rows.filter((r) => r.org_id === opts.orgId) : rows);

  try {
    summary.sessionsClosed = Number(
      must("sweep: close sessions", await db().rpc("close_expired_el_sessions", { p_usd_per_hour: env.ELEVENLABS_USD_PER_HOUR })) ?? 0,
    );
  } catch (e) {
    console.error(`sweep: close sessions: ${errorText(e)}`);
  }

  // Ends that did not get their final pass yet (taken before this run abandons more).
  const ending = scoped(
    must("sweep: ending", await db().from("meetings").select("id, org_id").eq("status", "ending")) as {
      id: string;
      org_id: string;
    }[],
  );

  const now = deps.now().getTime();
  const live = scoped(
    must(
      "sweep: live",
      await db().from("meetings").select("id, org_id, started_at, last_heartbeat_at, doc_paused_at, status").eq("status", "live"),
    ) as Pick<MeetingRow, "id" | "org_id" | "started_at" | "last_heartbeat_at" | "doc_paused_at" | "status">[],
  );
  const stale = (m: (typeof live)[number]) => presence(m, now) === "gone";
  for (const m of ending) {
    if (!left()) break;
    try {
      if ((await finishMeeting(m.id, { deadlineAt, deps: opts.deps })) === "done") summary.finished++;
    } catch (e) {
      console.error(`sweep: finish ${m.id}: ${errorText(e)}`);
    }
  }

  for (const m of live.filter(stale)) {
    if (!left()) break;
    try {
      const speech = must(
        "sweep: speech",
        await db().from("segments").select("segment_index").eq("meeting_id", m.id).limit(1),
      ) as unknown[];
      const status = autoEndStatus(speech.length > 0);
      const result = await endMeeting(m.id, {
        abandon: status === "abandoned",
        // done: ended when the last tab was heard from. abandoned: the claim time, so the 2 h
        // "Fortsätt mötet" window and the shown duration are not cut short.
        ...(status === "done" ? { endedAt: new Date(lastSeenMs(m)) } : {}),
        staleBefore: {
          cutoff: () => new Date(deps.now().getTime() - PRESENCE_GRACE_SEC * 1000),
          hadHeartbeat: m.last_heartbeat_at !== null,
        },
        deadlineAt,
        deps: opts.deps,
      });
      if (result !== "noop") summary[status === "done" ? "autoEnded" : "abandoned"]++;
    } catch (e) {
      console.error(`sweep: auto end ${m.id}: ${errorText(e)}`);
    }
  }

  if (env.KILL_SWITCH) return summary; // bookkeeping only

  const paused = scoped(
    must(
      "sweep: paused",
      await db().from("meetings").select("*").not("doc_paused_at", "is", null),
    ) as Pick<MeetingRow, "id" | "org_id" | "started_by" | "doc_paused_at" | "status" | "drive_account_sub">[],
  );
  for (const m of paused) {
    // `ending` meetings are retried above (their final pass resumes the Doc).
    if (!left() || (!m.started_by && !m.drive_account_sub) || m.status === "ending") continue;
    try {
      // Resumed once the grant that writes the Doc was renewed after the pause: the starter's
      // sign-in, or the förening's Drive account connected again (0070).
      const token = m.drive_account_sub
        ? await renewedOrgAccount(m.org_id, m.drive_account_sub)
        : (must(
            "sweep: token",
            await db().from("google_tokens").select("updated_at").eq("user_id", m.started_by!).maybeSingle(),
          ) as { updated_at: string } | null);
      if (!token || new Date(token.updated_at) <= new Date(m.doc_paused_at!)) continue;
      const result = await runTick(m.id, { final: m.status !== "live", deadlineAt }, opts.deps);
      if (result !== "doc_paused" && result !== "busy") {
        await logEvent(m.id, "resumed", { result });
        summary.resumed++;
      }
    } catch (e) {
      console.error(`sweep: resume ${m.id}: ${errorText(e)}`);
    }
  }

  // Summaries (0037) the end didn't send: a Doc that was paused at the end, or a failed attempt.
  try {
    summary.summaries = await sendPendingSummaries({ mailer: deps.mailer, now: deps.now, sleep: deps.sleep, summarizeMeeting: deps.summarizeMeeting }, { orgId: opts.orgId, left, deadlineAt });
  } catch (e) {
    console.error(`sweep: summaries: ${errorText(e)}`);
  }

  // Only live, unpaused, fresh meetings (paused ones keep their segments unassigned by design).
  const candidates = live.filter((m) => !stale(m) && !m.doc_paused_at).map((m) => m.id);
  if (!candidates.length) return summary;
  const pending = must(
    "sweep: unticked",
    await db().from("segments").select("meeting_id").in("meeting_id", candidates).is("tick_no", null).limit(1000),
  ) as { meeting_id: string }[];
  const pendingIds = new Set(pending.map((p) => p.meeting_id));
  for (const m of live) {
    if (!left()) break;
    if (!pendingIds.has(m.id) || !candidates.includes(m.id)) continue;
    await maybeTick(m.id, opts.deps, { deadlineAt });
    summary.caughtUp++;
  }
  return summary;
}
