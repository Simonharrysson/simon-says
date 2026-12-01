/**
 * One-off, read-only: how many of a meeting's transcript lines get a recognised voice, with the
 * shifts stored when its chunks were matched ("before") and with the shifts chooseShift picks now
 * ("after", from the same pyannote turns, with only the lines that existed when each job ran).
 * Also what the precedence makes of it: lines shown with the voice's name vs a name a person gave.
 * Counts only: never prints transcript text, names or the key.
 *
 *   SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… npx tsx scripts/voice-names-replay.ts <meeting-id>
 */
import { createClient } from "@supabase/supabase-js";
import { chunkShift, lineTime, placeTurns, priorShift, type ChunkTurn, type VoiceTurn } from "@/lib/voice/align";
import { nameLines, type VoiceSegment, type VoiceUser } from "@/lib/voice/lines";
import { pickName } from "@/lib/voice/precedence";
import { resolveSpeaker, type SpeakerMapRow } from "@/lib/segments/resolve";

const LINE_MARGIN_MS = 15_000;

async function main() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const meetingId = process.argv[2];
  if (!url || !key || !meetingId) throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, pass a meeting id.");
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const must = <T>(r: { data: T | null; error: { message: string } | null }, what: string): T => {
    if (r.error) throw new Error(`${what}: ${r.error.message}`);
    return r.data as T;
  };
  const meeting = must(await db.from("meetings").select("started_at").eq("id", meetingId).single(), "meeting") as { started_at: string };
  const segs = must(
    await db.from("segments").select("el_session_id, segment_index, run_index, speaker, start_ms, end_ms, wall_start_at, created_at").eq("meeting_id", meetingId).limit(20_000),
    "segments",
  ) as (VoiceSegment & { speaker: string; created_at: string })[];
  const turns = must(await db.from("voice_turns").select("seq, user_id, start_at, end_at, confidence").eq("meeting_id", meetingId).limit(5000), "turns") as {
    seq: number;
    user_id: string;
    start_at: string;
    end_at: string;
    confidence: number;
  }[];
  const chunks = must(await db.from("meeting_audio_chunks").select("seq, started_at, duration_ms").eq("meeting_id", meetingId).order("seq"), "chunks") as {
    seq: number;
    started_at: string;
    duration_ms: number;
  }[];
  const jobs = must(await db.from("audio_voice_jobs").select("seq, offset_ms, updated_at, status").eq("meeting_id", meetingId), "jobs") as {
    seq: number;
    offset_ms: number | null;
    updated_at: string;
    status: string;
  }[];
  const map = must(
    await db.from("speaker_map").select("*").eq("meeting_id", meetingId),
    "speaker_map",
  ) as (SpeakerMapRow & { el_session_id: string; needs_confirm: boolean; named_by: "human" | "round" | null; split: boolean; voice_off: boolean })[];
  const cands = must(await db.rpc("voice_candidates", { p_meeting_id: meetingId }).select("user_id"), "candidates") as { user_id: string }[];
  const ids = [...new Set([...turns.map((t) => t.user_id), ...cands.map((c) => c.user_id)])];
  const names = must(await db.rpc("voice_names", { p_meeting_id: meetingId, p_user_ids: ids }), "voice_names") as { user_id: string; name: string | null; person_id: string | null }[];
  const users = new Map<string, VoiceUser>(names.filter((n) => n.name).map((n) => [n.user_id, { name: n.name!, personId: n.person_id }]));
  const enrolled = new Set(names.map((n) => n.person_id).filter((p): p is string => Boolean(p)));

  const meetingStart = Date.parse(meeting.started_at);
  const job = new Map(jobs.map((j) => [j.seq, j]));
  const stored: VoiceTurn[] = turns.map((t) => ({ userId: t.user_id, startMs: Date.parse(t.start_at), endMs: Date.parse(t.end_at), confidence: t.confidence }));

  // The same pyannote turns, re-placed: chunk seconds = stored − stored shift − chunk start.
  const replay = (atJobTime: boolean): VoiceTurn[] => {
    const out: VoiceTurn[] = [];
    const shifts: number[] = [];
    for (const c of chunks) {
      const j = job.get(c.seq);
      if (!j || j.status !== "done") continue;
      const start = Date.parse(c.started_at);
      const raw: ChunkTurn[] = turns
        .filter((t) => t.seq === c.seq)
        .map((t) => ({ userId: t.user_id, start: (Date.parse(t.start_at) - (j.offset_ms ?? 0) - start) / 1000, end: (Date.parse(t.end_at) - (j.offset_ms ?? 0) - start) / 1000, confidence: t.confidence }));
      const near = segs
        .filter((s) => !atJobTime || Date.parse(s.created_at) <= Date.parse(j.updated_at))
        .map((s) => ({ s, ...lineTime(s, meetingStart) }))
        .filter((l) => l.startMs >= start - LINE_MARGIN_MS && l.startMs <= start + c.duration_ms + LINE_MARGIN_MS);
      const lines = near.map((l) => ({ key: `${l.s.el_session_id}:${l.s.segment_index}:${l.s.run_index}`, startMs: l.startMs, endMs: l.endMs, wall: Boolean(l.s.wall_start_at) }));
      const shift = chunkShift(start, raw, lines, priorShift(shifts), c.duration_ms);
      if (raw.length) shifts.push(shift);
      out.push(...placeTurns(start, raw, shift));
    }
    return out;
  };

  const report = (what: string, placed: VoiceTurn[]) => {
    const voices = nameLines(segs, meetingStart, placed, users);
    const perLabel: Record<string, number> = {};
    const shownPer: Record<string, number> = {};
    let shownByVoice = 0;
    let overruled = 0;
    for (const s of segs) {
      const k = `${s.el_session_id}:${s.segment_index}:${s.run_index}`;
      const v = voices.lines.get(k);
      if (!v || v.level !== "match") continue;
      perLabel[s.speaker] = (perLabel[s.speaker] ?? 0) + 1;
      const rows = map.filter((r) => r.el_session_id === s.el_session_id);
      const res = resolveSpeaker(rows, s.speaker);
      const row = rows.find((r) => r.speaker_label === res.label);
      const named = res.displayName !== res.label;
      const p = pickName({ name: named ? res.displayName : null, namedBy: row?.named_by ?? null, needsConfirm: Boolean(row?.needs_confirm), personId: res.personId, split: row?.split === true, voiceOff: row?.voice_off === true, enrolled: Boolean(named && res.personId && enrolled.has(res.personId)) }, v);
      if (p.source === "voice") {
        shownByVoice++;
        shownPer[s.speaker] = (shownPer[s.speaker] ?? 0) + 1;
      }
      else overruled++;
    }
    const total = Object.values(perLabel).reduce((a, b) => a + b, 0);
    console.log(`${what}: ${total}/${segs.length} lines carry a recognised voice ${JSON.stringify(perLabel)}; shown with it ${shownByVoice} ${JSON.stringify(shownPer)}, kept a person's naming ${overruled}`);
  };
  report("before (stored shifts)", stored);
  report("after (new search, lines at job time)", replay(true));
  report("after (new search, all lines)", replay(false));
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
