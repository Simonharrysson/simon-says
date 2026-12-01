import "server-only";
import { getEnv } from "@/lib/env";
import type { HeardWord } from "@/lib/segments/drift";

// ElevenLabs batch speech-to-text (Scribe), for the drift guard (0087): one saved audio chunk
// (~30 s of WebM/Opus) re-heard with its language forced. Never logs the key or the audio.

const STT_URL = "https://api.elevenlabs.io/v1/speech-to-text";
const MODEL = "scribe_v2";
/** A 30 s chunk comes back in a few seconds; a hung call must not hold the after() slot. */
const TIMEOUT_MS = 45_000;

export class BatchSttError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface BatchResult {
  languageCode: string | null;
  words: HeardWord[];
}

/** Re-hear one audio file in `languageCode` (ISO 639-1), with word timestamps. */
export async function transcribeBatch(audio: Blob, languageCode: string, fetchImpl: typeof fetch = fetch): Promise<BatchResult> {
  const form = new FormData();
  form.set("model_id", MODEL);
  form.set("language_code", languageCode);
  form.set("timestamps_granularity", "word");
  form.set("diarize", "false");
  form.set("tag_audio_events", "false");
  form.set("file", audio, "chunk.webm");
  const res = await fetchImpl(STT_URL, {
    method: "POST",
    headers: { "xi-api-key": getEnv().ELEVENLABS_API_KEY },
    body: form,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    const body = (await res.text().catch(() => "")).slice(0, 200);
    throw new BatchSttError(res.status, `ElevenLabs batch ${res.status}: ${body}`);
  }
  const json = (await res.json().catch(() => null)) as { language_code?: unknown; words?: unknown } | null;
  const words = Array.isArray(json?.words)
    ? (json.words as Record<string, unknown>[])
        .map((w) => ({ text: String(w.text ?? ""), start: Number(w.start), end: Number(w.end), type: typeof w.type === "string" ? w.type : undefined }))
        .filter((w) => Number.isFinite(w.start) && Number.isFinite(w.end))
    : [];
  return { languageCode: typeof json?.language_code === "string" ? json.language_code : null, words };
}

/** What a batch call of `seconds` of audio costs, in USD (at least ~1 s billed). */
export function batchUsd(seconds: number, usdPerHour = getEnv().ELEVENLABS_BATCH_USD_PER_HOUR): number {
  return (Math.max(1, seconds) / 3600) * usdPerHour;
}
