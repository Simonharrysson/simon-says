import "server-only";
import type { PersonOption, Speaker } from "@/components/live/types";
import { speakerLabelText, type RecentRun } from "@/lib/live/turns";
import { resolveSpeaker, type SpeakerMapRow } from "@/lib/segments/resolve";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { labelVoices, nameLines, type VoiceSegment } from "@/lib/voice/lines";
import { pickName } from "@/lib/voice/precedence";
import { loadVoiceData } from "@/lib/voice/read";
import { isNamed } from "./round";

// The live page's speaker list (Task 11): every label heard so far, per ElevenLabs session,
// resolved through merge aliases, with its name (or none: "Vem är detta?").

export interface HeardLabel {
  el_session_id: string;
  speaker: string;
  first_ms: number;
  talk_ms: number;
}

export type SpeakerRow = SpeakerMapRow & { el_session_id: string; needs_confirm?: boolean; named_by?: "human" | "round" | null };

// The label text lives with the client's turns (lib/live/turns.ts); re-exported for the server.
export { speakerLabelText };

/** One entry per resolved label, sessions in start order, then by first time heard. */
export function buildSpeakerList(
  heard: HeardLabel[],
  sessions: { id: string; started_at: string }[],
  rows: SpeakerRow[],
): Speaker[] {
  const order = [...sessions].sort((a, b) => a.started_at.localeCompare(b.started_at) || a.id.localeCompare(b.id));
  const sessionNo = new Map(order.map((s, i) => [s.id, i + 1]));
  const bySession = new Map<string, SpeakerRow[]>();
  for (const r of rows) bySession.set(r.el_session_id, [...(bySession.get(r.el_session_id) ?? []), r]);
  const out = new Map<string, Speaker & { firstMs: number; no: number }>();
  for (const h of heard) {
    if (h.speaker === "unknown") continue; // undiarized runs: not a person
    const sessionRows = bySession.get(h.el_session_id) ?? [];
    const target = resolveSpeaker(sessionRows, h.speaker).label;
    const key = `${h.el_session_id}::${target}`;
    const prev = out.get(key);
    if (prev) {
      prev.talkSeconds = (prev.talkSeconds ?? 0) + Number(h.talk_ms) / 1000;
      prev.firstMs = Math.min(prev.firstMs, Number(h.first_ms));
      continue;
    }
    const row = sessionRows.find((r) => r.speaker_label === target);
    const no = sessionNo.get(h.el_session_id) ?? 0;
    out.set(key, {
      elSessionId: h.el_session_id,
      speakerLabel: target,
      label: speakerLabelText(target, no),
      displayName: isNamed(row) ? row!.display_name : null,
      needsConfirm: isNamed(row) ? Boolean(row!.needs_confirm) : false,
      talkSeconds: Number(h.talk_ms) / 1000,
      firstMs: Number(h.first_ms),
      no,
    });
  }
  return [...out.values()]
    .sort((a, b) => a.no - b.no || a.firstMs - b.firstMs || a.speakerLabel.localeCompare(b.speakerLabel))
    .map(({ firstMs: _f, no: _n, ...s }) => ({ ...s, talkSeconds: Math.round(s.talkSeconds ?? 0) }));
}

export interface SpeakerView {
  currentElSessionId: string | null;
  /** The current session's name round has run (automatically or via "Klar"). */
  nameRoundDone: boolean;
  speakers: Speaker[];
  /** The org's people, names used in this meeting first. */
  people: PersonOption[];
  /**
   * GET only: the last RECENT_RUNS diarized runs, oldest first, speakers resolved through merges,
   * so a reloaded page has its transcript turns and quotes back. Only for whoever may see the
   * transcript (see the route).
   */
  recent?: RecentRun[];
}

/** How many recent runs the live page gets back on a read (a few minutes of talk). */
export const RECENT_RUNS = 160;

export async function loadSpeakerView(
  meeting: {
    id: string;
    org_id: string;
    current_el_session_id: string | null;
  },
  /**
   * Also read the recent transcript runs (server-only table, 0019). The caller decides who may see
   * them: the person recording the meeting, or any member when the org shares its transcript.
   */
  withRecent = false,
): Promise<SpeakerView> {
  const db = supabaseAdmin();
  const [heard, sessions, rows, people, recent, voiceData] = await Promise.all([
    db.rpc("meeting_speakers", { p_meeting_id: meeting.id }),
    db.from("el_sessions").select("id, started_at, name_round_at").eq("meeting_id", meeting.id),
    db
      .from("speaker_map")
      .select("el_session_id, speaker_label, display_name, person_id, merged_into_label, needs_confirm, named_by")
      .eq("meeting_id", meeting.id),
    db.from("people").select("id, name").eq("org_id", meeting.org_id),
    withRecent
      ? db
          .from("segments")
          .select("el_session_id, segment_index, run_index, speaker, text")
          .eq("meeting_id", meeting.id)
          .order("created_at", { ascending: false })
          .order("segment_index", { ascending: false })
          .order("run_index", { ascending: false })
          .limit(RECENT_RUNS)
      : Promise.resolve({ data: null, error: null }),
    // Röster (0081): recognised voices, if anyone in this meeting was recognised.
    loadVoiceData(meeting.id),
  ]);
  for (const [what, res] of Object.entries({ heard, sessions, rows, people, recent })) {
    if (res.error) throw new Error(`speakers: ${what}: ${res.error.message}`);
  }
  const sessionRows = (sessions.data ?? []) as { id: string; started_at: string; name_round_at: string | null }[];
  const mapRows = (rows.data ?? []) as SpeakerRow[];
  const used = new Set(mapRows.filter((r) => isNamed(r)).map((r) => r.person_id));
  const peopleList = ((people.data ?? []) as PersonOption[]).sort(
    (a, b) => Number(used.has(b.id)) - Number(used.has(a.id)) || a.name.localeCompare(b.name, "sv"),
  );
  const bySession = new Map<string, SpeakerRow[]>();
  for (const r of mapRows) bySession.set(r.el_session_id, [...(bySession.get(r.el_session_id) ?? []), r]);
  const recentRuns = withRecent
    ? ((recent.data ?? []) as { el_session_id: string; segment_index: number; run_index: number; speaker: string; text: string }[])
        .reverse()
        .map((r) => ({
          elSessionId: r.el_session_id,
          segmentIndex: r.segment_index,
          runIndex: r.run_index,
          speaker: resolveSpeaker(bySession.get(r.el_session_id) ?? [], r.speaker).label,
          text: r.text,
        }))
    : undefined;
  let speakers = buildSpeakerList((heard.data ?? []) as HeardLabel[], sessionRows, mapRows);
  if (voiceData) speakers = await withVoices(meeting.id, speakers, mapRows, bySession, voiceData);
  return {
    currentElSessionId: meeting.current_el_session_id,
    nameRoundDone: Boolean(sessionRows.find((s) => s.id === meeting.current_el_session_id)?.name_round_at),
    speakers,
    people: peopleList,
    ...(recentRuns ? { recent: recentRuns } : {}),
  };
}

/**
 * Röster: each speaker's name by the precedence of lib/voice/precedence.ts, with the voice that
 * holds most of that label's talk (a label two people share keeps its own name or none).
 */
async function withVoices(
  meetingId: string,
  speakers: Speaker[],
  rows: SpeakerRow[],
  bySession: Map<string, SpeakerRow[]>,
  data: NonNullable<Awaited<ReturnType<typeof loadVoiceData>>>,
): Promise<Speaker[]> {
  const db = supabaseAdmin();
  const { data: meeting } = await db.from("meetings").select("started_at").eq("id", meetingId).maybeSingle();
  if (!meeting) return speakers;
  const segments: (VoiceSegment & { speaker: string })[] = [];
  for (let from = 0; from < 20_000; from += 1000) {
    const { data: page, error } = await db
      .from("segments")
      .select("el_session_id, segment_index, run_index, speaker, start_ms, end_ms, wall_start_at")
      .eq("meeting_id", meetingId)
      .order("el_session_id")
      .order("segment_index")
      .order("run_index")
      .range(from, from + 999);
    if (error) {
      console.error(`speakers ${meetingId}: voice lines: ${error.message}`.slice(0, 200));
      return speakers;
    }
    segments.push(...((page ?? []) as (VoiceSegment & { speaker: string })[]));
    if ((page ?? []).length < 1000) break;
  }
  const voices = nameLines(segments, Date.parse(meeting.started_at as string), data.turns, data.users);
  const byLabel = labelVoices(segments, voices, (s) => {
    const raw = (s as VoiceSegment & { speaker: string }).speaker;
    return raw === "unknown" ? null : `${s.el_session_id}::${resolveSpeaker(bySession.get(s.el_session_id) ?? [], raw).label}`;
  });
  return speakers.map((sp) => {
    const voice = byLabel.get(`${sp.elSessionId}::${sp.speakerLabel}`);
    if (!voice) return sp;
    const row = rows.find((r) => r.el_session_id === sp.elSessionId && r.speaker_label === sp.speakerLabel);
    const p = pickName({ name: sp.displayName, namedBy: row?.named_by ?? null, needsConfirm: sp.needsConfirm, personId: row?.person_id ?? null }, voice);
    return { ...sp, displayName: p.name, needsConfirm: p.needsConfirm, ...(p.source === "voice" || p.source === "suggest" ? { byVoice: true } : {}) };
  });
}
