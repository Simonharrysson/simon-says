import "server-only";
import { AUDIO_BUCKET, audioPath } from "@/lib/audio/upload";
import { isUuid } from "@/lib/db/ids";
import { getEnv } from "@/lib/env";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { mayOpenAdmin } from "./gate";
import { NotAdminError } from "./load";

// The saved meeting audio (0079) for the Simon Says team only (ADMIN_EMAILS): to listen to a
// meeting next to its transcript and compare it with the notes. Nobody else, not even an org's
// admins: every function checks the gate before any service-role call.

export interface AudioMeetingRow {
  meetingId: string;
  title: string | null;
  orgName: string;
  orgKind: string;
  startedAt: string;
  endedAt: string | null;
  chunks: number;
  audioMs: number;
  bytes: number;
}

export interface AudioChunk {
  seq: number;
  startedAt: string;
  durationMs: number;
  bytes: number;
}

export interface TranscriptLine {
  at: string;
  speaker: string;
  text: string;
}

export interface MeetingAudio {
  meeting: AudioMeetingRow;
  chunks: AudioChunk[];
  transcript: TranscriptLine[];
}

function gate(email: string | null | undefined): void {
  if (!mayOpenAdmin(email, getEnv())) throw new NotAdminError();
}

/** The latest meetings with saved audio. */
export async function loadAudioMeetings(email: string | null | undefined, limit = 30): Promise<AudioMeetingRow[]> {
  gate(email);
  const { data, error } = await supabaseAdmin().rpc("admin_audio_meetings", { p_limit: limit });
  if (error) throw new Error(`admin_audio_meetings: ${error.message}`);
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    meetingId: String(r.meeting_id),
    title: (r.title as string | null) ?? null,
    orgName: String(r.org_name ?? ""),
    orgKind: String(r.org_kind ?? "forening"),
    startedAt: String(r.started_at),
    endedAt: (r.ended_at as string | null) ?? null,
    chunks: Number(r.chunks ?? 0),
    audioMs: Number(r.audio_ms ?? 0),
    bytes: Number(r.bytes ?? 0),
  }));
}

/** One meeting's chunks and its transcript (clock times), or null when it has no saved audio. */
export async function loadMeetingAudio(email: string | null | undefined, meetingId: string): Promise<MeetingAudio | null> {
  gate(email);
  if (!isUuid(meetingId)) return null;
  const db = supabaseAdmin();
  const [{ data: m, error: mError }, { data: chunks, error: cError }] = await Promise.all([
    db.from("meetings").select("id, title, started_at, ended_at, orgs(name, kind)").eq("id", meetingId).maybeSingle(),
    db
      .from("meeting_audio_chunks")
      .select("seq, started_at, duration_ms, bytes")
      .eq("meeting_id", meetingId)
      .not("uploaded_at", "is", null)
      .order("seq"),
  ]);
  if (mError) throw new Error(`audio meeting: ${mError.message}`);
  if (cError) throw new Error(`audio chunks: ${cError.message}`);
  if (!m || !chunks?.length) return null;

  const [{ data: sessions, error: sError }, { data: segments, error: gError }] = await Promise.all([
    db.from("el_sessions").select("id, started_at").eq("meeting_id", meetingId),
    db.from("segments").select("el_session_id, speaker, text, start_ms").eq("meeting_id", meetingId).limit(5000),
  ]);
  if (sError) throw new Error(`audio sessions: ${sError.message}`);
  if (gError) throw new Error(`audio segments: ${gError.message}`);
  const sessionStart = new Map((sessions ?? []).map((s) => [s.id as string, Date.parse(s.started_at as string)]));
  const transcript = (segments ?? [])
    .map((s) => ({ ms: (sessionStart.get(s.el_session_id as string) ?? NaN) + Number(s.start_ms), speaker: String(s.speaker), text: String(s.text) }))
    .filter((s) => Number.isFinite(s.ms))
    .sort((a, b) => a.ms - b.ms)
    .map((s) => ({ at: new Date(s.ms).toISOString(), speaker: s.speaker, text: s.text }));

  const org = (Array.isArray(m.orgs) ? m.orgs[0] : m.orgs) as { name?: string; kind?: string } | null;
  const list: AudioChunk[] = chunks.map((c) => ({
    seq: Number(c.seq),
    startedAt: String(c.started_at),
    durationMs: Number(c.duration_ms),
    bytes: Number(c.bytes),
  }));
  return {
    meeting: {
      meetingId,
      title: (m.title as string | null) ?? null,
      orgName: org?.name ?? "",
      orgKind: org?.kind ?? "forening",
      startedAt: String(m.started_at),
      endedAt: (m.ended_at as string | null) ?? null,
      chunks: list.length,
      audioMs: list.reduce((a, c) => a + c.durationMs, 0),
      bytes: list.reduce((a, c) => a + c.bytes, 0),
    },
    chunks: list,
    transcript,
  };
}

/** One chunk's bytes, or null (not found, not uploaded). */
export async function readAudioChunk(email: string | null | undefined, meetingId: string, seq: number): Promise<Blob | null> {
  gate(email);
  if (!isUuid(meetingId) || !Number.isInteger(seq) || seq < 0) return null;
  const db = supabaseAdmin();
  const { data: row, error } = await db
    .from("meeting_audio_chunks")
    .select("org_id")
    .eq("meeting_id", meetingId)
    .eq("seq", seq)
    .not("uploaded_at", "is", null)
    .maybeSingle();
  if (error) throw new Error(`audio chunk: ${error.message}`);
  if (!row) return null;
  const { data, error: dlError } = await db.storage.from(AUDIO_BUCKET).download(audioPath(row.org_id as string, meetingId, seq));
  if (dlError || !data) return null;
  return data;
}
