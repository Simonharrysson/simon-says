import "server-only";
import { getEnv } from "@/lib/env";

// pyannoteAI's API (verified 2026-11-30): Bearer PYANNOTE_API_KEY, jobs polled at /jobs/{id}.
// Outputs are deleted after 24 h, uploaded media after 48 h. Nothing here logs audio, a voiceprint
// or the key; errors carry the HTTP status and pyannote's short message only.

export const VOICE_MODEL = "precision-2";
const TIMEOUT_MS = 20_000;

export class PyannoteError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "PyannoteError";
  }
}

export type JobStatus = "pending" | "created" | "running" | "succeeded" | "failed" | "canceled";
export interface Job<T = unknown> {
  id: string;
  status: JobStatus;
  output?: T;
}

function config() {
  const env = getEnv();
  if (!env.PYANNOTE_API_KEY) throw new PyannoteError("pyannote: no key", 0);
  return { base: env.PYANNOTE_API_URL.replace(/\/+$/, ""), key: env.PYANNOTE_API_KEY };
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const { base, key } = config();
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  const text = await res.text();
  if (!res.ok) {
    let detail = "";
    try {
      const j = JSON.parse(text) as { message?: unknown; detail?: unknown };
      detail = typeof j.message === "string" ? j.message : typeof j.detail === "string" ? j.detail : "";
    } catch {
      /* not JSON */
    }
    throw new PyannoteError(`pyannote ${method} ${path.split("?")[0].replace(/\/[^/]{16,}$/, "/…")}: ${res.status}${detail ? ` ${detail.slice(0, 120)}` : ""}`, res.status);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

/**
 * Upload bytes to pyannote's temporary media store (deleted by pyannote after 48 h) and return the
 * `media://` url to use in a job. Used for the enrolment sample and the "Testa" clip only: meeting chunks go by a signed
 * URL of our own private bucket, so they are never re-uploaded.
 */
export async function uploadMedia(key: string, bytes: Uint8Array, _contentType?: string): Promise<string> {
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(key)) throw new PyannoteError("pyannote: bad media key", 0);
  const url = `media://${key}`;
  const { url: put } = await call<{ url?: unknown }>("POST", "/media/input", { url });
  if (typeof put !== "string" || (!/^https:\/\//.test(put) && !put.startsWith(config().base))) throw new PyannoteError("pyannote: no upload url", 0);
  const res = await fetch(put, {
    method: "PUT",
    // As verified against the API (2026-11-30): the presigned URL is for raw octet-stream.
    headers: { "content-type": "application/octet-stream" },
    body: bytes as BodyInit,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new PyannoteError(`pyannote: upload: ${res.status}`, res.status);
  return url;
}

/** Start a voiceprint job (input ≤ 30 s, one speaker). */
export async function startVoiceprint(url: string): Promise<string> {
  const { jobId } = await call<{ jobId?: unknown }>("POST", "/voiceprint", { url, model: VOICE_MODEL });
  if (typeof jobId !== "string" || !jobId) throw new PyannoteError("pyannote: no job id", 0);
  return jobId;
}

export interface IdentifyRequest {
  url: string;
  /** 1–50; a label must not start with SPEAKER_ (ours are user ids). */
  voiceprints: { label: string; voiceprint: string }[];
  webhook?: string;
}

/** Start an identification job. Exclusive matching, threshold 0: we apply our own thresholds. */
export async function startIdentify(req: IdentifyRequest): Promise<string> {
  if (req.voiceprints.length < 1 || req.voiceprints.length > 50) throw new PyannoteError("pyannote: 1–50 voiceprints", 0);
  if (req.voiceprints.some((v) => v.label.startsWith("SPEAKER_"))) throw new PyannoteError("pyannote: reserved label", 0);
  const { jobId } = await call<{ jobId?: unknown }>("POST", "/identify", {
    url: req.url,
    model: VOICE_MODEL,
    voiceprints: req.voiceprints,
    matching: { exclusive: true, threshold: 0 },
    ...(req.webhook ? { webhook: req.webhook } : {}),
  });
  if (typeof jobId !== "string" || !jobId) throw new PyannoteError("pyannote: no job id", 0);
  return jobId;
}

const STATUSES = new Set<JobStatus>(["pending", "created", "running", "succeeded", "failed", "canceled"]);

/** A job's status and, once it succeeded, its output. Always fetched with our key. */
export async function getJob<T = unknown>(jobId: string): Promise<Job<T>> {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(jobId)) throw new PyannoteError("pyannote: bad job id", 0);
  const j = await call<{ jobId?: unknown; id?: unknown; status?: unknown; output?: unknown }>("GET", `/jobs/${encodeURIComponent(jobId)}`);
  const status = typeof j.status === "string" && STATUSES.has(j.status as JobStatus) ? (j.status as JobStatus) : "pending";
  return { id: jobId, status, ...(j.output !== undefined ? { output: j.output as T } : {}) };
}

export const isFinished = (s: JobStatus) => s === "succeeded" || s === "failed" || s === "canceled";
