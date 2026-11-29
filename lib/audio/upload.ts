// Checks for one uploaded audio chunk (POST /api/meetings/[id]/audio). Pure, so it is tested
// without a server. The route (app/api/meetings/[id]/audio/route.ts) does the auth and storage.
import { isUuid } from "@/lib/db/ids";
import { CHUNK_ID_HEADER, DURATION_HEADER, STARTED_AT_HEADER } from "./recorder";

export const AUDIO_BUCKET = "meeting-audio";
/** 30 s at 24 kbit/s is about 90 KB; this leaves room for a late rotation, never a whole meeting. */
export const MAX_CHUNK_BYTES = 1_500_000;
export const MAX_CHUNK_DURATION_MS = 10 * 60_000;
/** The last chunk (Avsluta, an automatic stop) may arrive just after the meeting ended. */
export const END_GRACE_MS = 10 * 60_000;
/** The browser's clock may be a little off. */
const CLOCK_SLACK_MS = 5 * 60_000;
/** Every WebM file starts with the EBML magic number. */
const EBML = [0x1a, 0x45, 0xdf, 0xa3];

/** `<org id>/<meeting id>/<seq>.webm`: built here, never taken from the client. */
export function audioPath(orgId: string, meetingId: string, seq: number): string {
  return `${orgId}/${meetingId}/${seq}.webm`;
}

export interface ChunkMeta {
  chunkId: string;
  startedAt: Date;
  durationMs: number;
}

export type ChunkRefusal = { error: string; status: number };

/** The headers of an upload, or why they are refused. */
export function parseChunkHeaders(h: Headers, now = Date.now()): ChunkMeta | ChunkRefusal {
  const type = (h.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "audio/webm") return { error: "bad_type", status: 415 };
  const length = Number(h.get("content-length") ?? NaN);
  if (Number.isFinite(length) && length > MAX_CHUNK_BYTES) return { error: "too_large", status: 413 };
  const chunkId = h.get(CHUNK_ID_HEADER) ?? "";
  if (!isUuid(chunkId)) return { error: "bad_request", status: 400 };
  const startedMs = Date.parse(h.get(STARTED_AT_HEADER) ?? "");
  if (!Number.isFinite(startedMs) || startedMs > now + CLOCK_SLACK_MS) return { error: "bad_request", status: 400 };
  const durationMs = Number(h.get(DURATION_HEADER) ?? NaN);
  if (!Number.isInteger(durationMs) || durationMs < 0 || durationMs > MAX_CHUNK_DURATION_MS) return { error: "bad_request", status: 400 };
  return { chunkId: chunkId.toLowerCase(), startedAt: new Date(startedMs), durationMs };
}

/** The body itself: not empty, not too large, and really a WebM file. */
export function checkChunkBody(bytes: Uint8Array): ChunkRefusal | null {
  if (bytes.byteLength === 0) return { error: "bad_request", status: 400 };
  if (bytes.byteLength > MAX_CHUNK_BYTES) return { error: "too_large", status: 413 };
  if (bytes.byteLength < EBML.length || EBML.some((b, i) => bytes[i] !== b)) return { error: "bad_type", status: 415 };
  return null;
}

export interface UploadMeeting {
  started_by: string | null;
  status: string;
  ended_at: string | null;
  is_test?: boolean | null;
}

/**
 * May this user upload audio for this meeting now? Only the person who started it, only a real
 * meeting (never Testmöte), only while it runs, plus a short grace for the last chunk.
 */
export function mayUpload(m: UploadMeeting, userId: string, now = Date.now()): ChunkRefusal | null {
  if (m.started_by !== userId) return { error: "not_starter", status: 403 };
  if (m.is_test) return { error: "test_meeting", status: 409 };
  if (m.status === "live" || m.status === "ending") return null;
  const ended = m.ended_at ? Date.parse(m.ended_at) : NaN;
  if (Number.isFinite(ended) && now - ended <= END_GRACE_MS) return null;
  return { error: "not_live", status: 409 };
}
