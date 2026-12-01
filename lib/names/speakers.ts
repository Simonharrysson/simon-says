import "server-only";
import { speakerKeyString, type PersonOption, type Speaker } from "@/components/live/types";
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

export type SpeakerRow = SpeakerMapRow & { el_session_id: string; needs_confirm?: boolean; named_by?: "human" | "round" | null; split?: boolean };

// The label text lives with the client's turns (lib/live/turns.ts); re-exported for the server.
export { speakerLabelText };

/** A speaker entry while the list is built: its meeting-wide number and first time heard. */
type Entry = Speaker & { firstMs: number; no: number };

/**
 * One entry per resolved label (through merge aliases), with its meeting-wide "Talare n": every
 * raw label heard is numbered once, in first-heard order across the meeting's sessions (start
 * order, then first time heard), and a resolved label takes the lowest number of its raw labels.
 * A label heard later only ever gets a higher number, so a number never changes once shown
 * (gaps are fine: a merged label's number goes unused).
 */
function speakerEntries(heard: HeardLabel[], sessions: { id: string; started_at: string }[], rows: SpeakerRow[]): Entry[] {
  const order = [...sessions].sort((a, b) => a.started_at.localeCompare(b.started_at) || a.id.localeCompare(b.id));
  const sessionNo = new Map(order.map((s, i) => [s.id, i + 1]));
  const bySession = new Map<string, SpeakerRow[]>();
  for (const r of rows) bySession.set(r.el_session_id, [...(bySession.get(r.el_session_id) ?? []), r]);
  const voices = heard
    .filter((h) => h.speaker !== "unknown") // undiarized runs: not a person
    .sort(
      (a, b) =>
        (sessionNo.get(a.el_session_id) ?? 0) - (sessionNo.get(b.el_session_id) ?? 0) ||
        Number(a.first_ms) - Number(b.first_ms) ||
        a.speaker.localeCompare(b.speaker),
    );
  const out = new Map<string, Entry>();
  voices.forEach((h, i) => {
    const no = i + 1;
    const sessionRows = bySession.get(h.el_session_id) ?? [];
    const target = resolveSpeaker(sessionRows, h.speaker).label;
    const key = `${h.el_session_id}::${target}`;
    const prev = out.get(key);
    if (prev) {
      prev.talkSeconds = (prev.talkSeconds ?? 0) + Number(h.talk_ms) / 1000;
      prev.firstMs = Math.min(prev.firstMs, Number(h.first_ms));
      if (no < prev.no) Object.assign(prev, { no, label: speakerLabelText(target, no) });
      return;
    }
    const row = sessionRows.find((r) => r.speaker_label === target);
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
  });
  return [...out.values()];
}

const normName = (s: string) => s.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * One speaker list for the whole meeting. Entries that are surely the same person, across
 * sessions or within one, become one: the same person (person_id) or the same confirmed name,
 * whether a person gave it, the name round did or a recognised voice (Röster). A guess waiting
 * for "Stämmer" never merges. The merged entry keeps its earliest key and number, sums the talk,
 * and lists every key it stands for in `aliases` (the transcript's lines and a rename use them).
 */
export function mergeSpeakers(entries: (Entry & { personId?: string | null })[]): Speaker[] {
  const groups = new Map<string, (Entry & { personId?: string | null })[]>();
  const sorted = [...entries].sort((a, b) => a.no - b.no || a.firstMs - b.firstMs || a.speakerLabel.localeCompare(b.speakerLabel));
  for (const e of sorted) {
    const id =
      e.displayName && !e.needsConfirm
        ? e.personId
          ? `p:${e.personId}`
          : `n:${normName(e.displayName)}`
        : `k:${speakerKeyString(e)}`;
    groups.set(id, [...(groups.get(id) ?? []), e]);
  }
  // A typed name without a person (a Testmöte, or before the person existed) joins the ONE person
  // of that name. Two different people with the same name never merge: with two "Anna"s it stays
  // apart.
  const people = new Map<string, string[]>();
  for (const id of groups.keys()) {
    if (!id.startsWith("p:")) continue;
    const name = normName(groups.get(id)![0].displayName!);
    people.set(name, [...(people.get(name) ?? []), id]);
  }
  for (const [id, list] of [...groups]) {
    if (!id.startsWith("n:")) continue;
    const owners = people.get(id.slice(2)) ?? [];
    if (owners.length !== 1) continue;
    groups.set(owners[0], [...groups.get(owners[0])!, ...list].sort((a, b) => a.no - b.no));
    groups.delete(id);
  }
  return [...groups.values()]
    .map((list) => {
      const [first, ...rest] = list;
      const talk = list.reduce((sum, e) => sum + (e.talkSeconds ?? 0), 0);
      const { firstMs: _f, no: _n, personId: _p, ...base } = first;
      const merged: Speaker & { no: number } = {
        ...base,
        // The most recent entry's name wins (a later naming, a voice found later).
        displayName: list[list.length - 1].displayName,
        talkSeconds: Math.round(talk),
        no: first.no,
      };
      if (list.some((e) => e.byVoice)) merged.byVoice = true;
      if (rest.length) {
        merged.aliases = rest.map((e) => ({ elSessionId: e.elSessionId, speakerLabel: e.speakerLabel }));
        // Each label it stands for, by its own number: "Inte samma person" takes one back out.
        merged.parts = rest.map((e) => ({ elSessionId: e.elSessionId, speakerLabel: e.speakerLabel, label: e.label }));
      }
      return merged;
    })
    .sort((a, b) => a.no - b.no)
    .map(({ no: _n, ...s }) => s);
}

/** The meeting's speaker list (see speakerEntries and mergeSpeakers), without recognised voices. */
export function buildSpeakerList(
  heard: HeardLabel[],
  sessions: { id: string; started_at: string }[],
  rows: SpeakerRow[],
): Speaker[] {
  return mergeSpeakers(withPersonIds(speakerEntries(heard, sessions, rows), rows));
}

function withPersonIds(entries: Entry[], rows: SpeakerRow[]): (Entry & { personId: string | null })[] {
  return entries.map((e) => ({
    ...e,
    personId: e.displayName ? (rows.find((r) => r.el_session_id === e.elSessionId && r.speaker_label === e.speakerLabel)?.person_id ?? null) : null,
  }));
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
      .select("el_session_id, speaker_label, display_name, person_id, merged_into_label, needs_confirm, named_by, split")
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
  let entries = withPersonIds(speakerEntries((heard.data ?? []) as HeardLabel[], sessionRows, mapRows), mapRows);
  if (voiceData) entries = await withVoices(meeting.id, entries, mapRows, bySession, voiceData);
  const speakers = mergeSpeakers(entries);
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
async function withVoices<S extends Speaker & { personId: string | null }>(
  meetingId: string,
  speakers: S[],
  rows: SpeakerRow[],
  bySession: Map<string, SpeakerRow[]>,
  data: NonNullable<Awaited<ReturnType<typeof loadVoiceData>>>,
): Promise<S[]> {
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
    const p = pickName({ name: sp.displayName, namedBy: row?.named_by ?? null, needsConfirm: sp.needsConfirm, personId: row?.person_id ?? null, split: row?.split === true }, voice);
    return {
      ...sp,
      displayName: p.name,
      needsConfirm: p.needsConfirm,
      personId: p.personId ?? sp.personId,
      ...(p.source === "voice" || p.source === "suggest" ? { byVoice: true } : {}),
    };
  });
}
