// The meeting's audio, saved for 90 days so the Simon Says team can compare it with the notes
// (Simon, 2026-11-29: "all meetings, for now"). The capture hands over the exact sound that goes
// to the transcription (the mic, or the mic mixed with the call tab: capture.ts / call-capture.ts
// `recordStream`); MediaRecorder turns it into Opus in WebM at a low bitrate.
//
// Rules:
// - Every chunk is a standalone file: the recorder is rotated every CHUNK_MS (a new one starts,
//   then the old one stops), so each <seq>.webm plays on its own and a reload or a mic recovery
//   never leaves a header in the middle of a file.
// - Records only while the stream is running (live, connecting, reconnecting). Pausa, a lost call
//   tab, Avsluta and every automatic stop end the chunk at once: "Pausa stoppar allt" stays true.
// - It never gets in the way of the transcription. Nothing here is awaited by the live path; an
//   upload that fails is retried with backoff and then dropped (logged). The queue is bounded.
// - The server assigns the seq (idempotent on the chunk id), so a reload or Fortsätt mötet
//   continues the sequence without the browser remembering anything.
// - No MediaRecorder or no WebM/Opus (older Safari): nothing is recorded; the meeting runs as before.

export const AUDIO_MIME = "audio/webm;codecs=opus";
/** One file every 30 s. */
export const CHUNK_MS = 30_000;
/** Opus at 24 kbit/s mono: clear speech, about 10.8 MB per hour. */
export const AUDIO_BITS_PER_SECOND = 24_000;
/** Waits between upload attempts; after the last one the chunk is dropped. */
export const UPLOAD_BACKOFF_MS = [2000, 5000, 15_000, 30_000, 60_000] as const;
export const UPLOAD_TIMEOUT_MS = 20_000;
/** The server's rate limit answered (429): try again after this, the attempt not counted. */
export const RATE_WAIT_MS = 15_000;
/** At most this many chunks wait for the net (about 10 minutes); the oldest goes first. */
export const MAX_QUEUE = 20;
/** Shorter than this is not worth a file (a pause right after a rotation). */
export const MIN_CHUNK_MS = 300;

export const CHUNK_ID_HEADER = "x-audio-chunk-id";
export const STARTED_AT_HEADER = "x-audio-started-at";
export const DURATION_HEADER = "x-audio-duration-ms";

/** Answers that no retry will change: drop the chunk at once. */
const PERMANENT = new Set([400, 403, 404, 409, 410, 413, 415, 422]);

/** The subset of MediaRecorder the recorder uses (also implemented by test fakes). */
export interface RecorderLike {
  readonly state: "inactive" | "recording" | "paused";
  start(): void;
  stop(): void;
  ondataavailable: ((ev: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((ev: unknown) => void) | null;
}

export interface MeetingRecorderOptions {
  meetingId: string;
  fetch?: typeof fetch;
  /** Makes a MediaRecorder for the stream; null when this browser can't record WebM/Opus. */
  createRecorder?: ((stream: MediaStream) => RecorderLike) | null;
  chunkMs?: number;
  now?: () => number;
  randomId?: () => string;
  log?: (message: string, detail?: unknown) => void;
}

interface Segment {
  rec: RecorderLike;
  startedAt: number;
  parts: Blob[];
}

export interface QueuedChunk {
  id: string;
  startedAt: number;
  durationMs: number;
  blob: Blob;
  attempt: number;
}

/** The browser's MediaRecorder for WebM/Opus, or null where it can't be had. */
export function browserRecorderFactory(): ((stream: MediaStream) => RecorderLike) | null {
  const MR = (globalThis as unknown as { MediaRecorder?: typeof MediaRecorder }).MediaRecorder;
  if (!MR || typeof MR.isTypeSupported !== "function" || !MR.isTypeSupported(AUDIO_MIME)) return null;
  return (stream) => new MR(stream, { mimeType: AUDIO_MIME, audioBitsPerSecond: AUDIO_BITS_PER_SECOND }) as unknown as RecorderLike;
}

export class MeetingRecorder {
  private readonly fetch: typeof fetch;
  private readonly create: ((stream: MediaStream) => RecorderLike) | null;
  private readonly chunkMs: number;
  private readonly now: () => number;
  private readonly randomId: () => string;
  private readonly log: (message: string, detail?: unknown) => void;
  private stream: MediaStream | null = null;
  private active = false;
  private closed = false;
  private segment: Segment | null = null;
  private rotateTimer: ReturnType<typeof setTimeout> | null = null;
  private queue: QueuedChunk[] = [];
  private uploading = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Chunks still being encoded (a stop's last data not in yet). */
  private finishing = 0;
  private idleWaiters: (() => void)[] = [];

  constructor(private readonly o: MeetingRecorderOptions) {
    this.fetch = o.fetch ?? ((...a) => globalThis.fetch(...a));
    this.create = o.createRecorder === undefined ? browserRecorderFactory() : o.createRecorder;
    this.chunkMs = o.chunkMs ?? CHUNK_MS;
    this.now = o.now ?? Date.now;
    this.randomId = o.randomId ?? (() => crypto.randomUUID());
    this.log = o.log ?? (() => {});
    if (!this.create) this.log("audio: this browser can't record WebM/Opus; nothing is saved");
  }

  /** Can this browser record at all? */
  get supported(): boolean {
    return this.create !== null;
  }

  /** Chunks waiting to upload (for tests and the log). */
  get pending(): number {
    return this.queue.length + this.finishing + (this.segment ? 1 : 0);
  }

  /** The capture's recording stream changed (opened, rebuilt by a recover, closed). */
  setStream(stream: MediaStream | null): void {
    if (stream === this.stream) return;
    this.endSegment();
    this.stream = stream;
    this.maybeStart();
  }

  /** Record while true (the stream is running), never while false (paused, stopping, stopped). */
  setActive(active: boolean): void {
    if (active === this.active) return;
    this.active = active;
    if (active) this.maybeStart();
    else this.endSegment();
  }

  /**
   * Avsluta: end the current chunk and try to upload what waits, for at most `maxMs`. Never
   * throws, never takes longer than `maxMs`. Retries left after that are given up.
   */
  async finish(maxMs: number): Promise<void> {
    this.active = false;
    this.endSegment();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.idle(),
      new Promise<void>((r) => {
        timer = setTimeout(r, maxMs);
      }),
    ]);
    clearTimeout(timer);
    this.close();
  }

  /** Stop everything at once (the page goes away). Nothing more is uploaded. */
  close(): void {
    this.closed = true;
    this.active = false;
    this.endSegment();
    if (this.rotateTimer) clearTimeout(this.rotateTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.rotateTimer = null;
    this.retryTimer = null;
    if (this.queue.length) this.log(`audio: ${this.queue.length} chunk(s) not uploaded`);
    this.queue = [];
    this.wakeIdle();
  }

  private maybeStart(): void {
    if (this.closed || !this.active || !this.stream || !this.create || this.segment) return;
    this.segment = this.begin(this.stream);
    this.scheduleRotate();
  }

  private begin(stream: MediaStream): Segment | null {
    let rec: RecorderLike;
    try {
      rec = this.create!(stream);
    } catch (e) {
      this.log("audio: recorder could not start", String(e));
      return null;
    }
    const seg: Segment = { rec, startedAt: this.now(), parts: [] };
    rec.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) seg.parts.push(ev.data);
    };
    rec.onerror = (ev) => this.log("audio: recorder error", String((ev as { error?: unknown })?.error ?? ev));
    try {
      rec.start();
    } catch (e) {
      this.log("audio: recorder could not start", String(e));
      return null;
    }
    return seg;
  }

  private scheduleRotate(): void {
    if (this.rotateTimer) clearTimeout(this.rotateTimer);
    this.rotateTimer = setTimeout(() => {
      this.rotateTimer = null;
      this.rotate();
    }, this.chunkMs);
  }

  /** A new file: the next recorder starts before the old one stops, so the gap is a few ms. */
  private rotate(): void {
    const old = this.segment;
    this.segment = null;
    if (this.active && this.stream && !this.closed) {
      this.segment = this.begin(this.stream);
      this.scheduleRotate();
    }
    if (old) this.seal(old);
  }

  private endSegment(): void {
    if (this.rotateTimer) clearTimeout(this.rotateTimer);
    this.rotateTimer = null;
    const seg = this.segment;
    this.segment = null;
    if (seg) this.seal(seg);
  }

  /** Stop a recorder; once its last data is in, queue the file. */
  private seal(seg: Segment): void {
    const endedAt = this.now();
    if (seg.rec.state === "inactive") {
      this.enqueue(seg, endedAt);
      return;
    }
    this.finishing++;
    let done = false;
    const complete = () => {
      if (done) return;
      done = true;
      this.finishing--;
      this.enqueue(seg, endedAt);
    };
    seg.rec.onstop = complete;
    try {
      seg.rec.stop();
    } catch {
      complete();
    }
    // A recorder whose track died may never fire onstop: don't wait for it forever.
    setTimeout(complete, 3000);
  }

  private enqueue(seg: Segment, endedAt: number): void {
    const durationMs = Math.max(0, endedAt - seg.startedAt);
    const blob = new Blob(seg.parts, { type: "audio/webm" });
    if (blob.size === 0 || durationMs < MIN_CHUNK_MS) {
      this.pump();
      return;
    }
    this.queue.push({ id: this.randomId(), startedAt: seg.startedAt, durationMs, blob, attempt: 0 });
    while (this.queue.length > MAX_QUEUE) {
      this.queue.shift();
      this.log("audio: queue full, oldest chunk dropped");
    }
    this.pump();
  }

  private pump(): void {
    if (this.uploading || this.retryTimer) return this.wakeIdle();
    const next = this.queue[0];
    if (!next) return this.wakeIdle();
    this.uploading = true;
    void this.upload(next).then((outcome) => {
      this.uploading = false;
      if (this.queue[0] !== next) return this.pump(); // closed or dropped meanwhile
      if (outcome === "done" || outcome === "drop") {
        this.queue.shift();
        this.pump();
        return;
      }
      const wait = outcome === "wait" ? RATE_WAIT_MS : UPLOAD_BACKOFF_MS[next.attempt];
      if (outcome !== "wait") next.attempt++;
      if (wait === undefined) {
        this.log("audio: chunk dropped after retries");
        this.queue.shift();
        this.pump();
        return;
      }
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.pump();
      }, wait);
      this.wakeIdle();
    });
  }

  private async upload(c: QueuedChunk): Promise<"done" | "retry" | "drop" | "wait"> {
    try {
      const res = await this.fetch(`/api/meetings/${this.o.meetingId}/audio`, {
        method: "POST",
        headers: {
          "content-type": "audio/webm",
          [CHUNK_ID_HEADER]: c.id,
          [STARTED_AT_HEADER]: new Date(c.startedAt).toISOString(),
          [DURATION_HEADER]: String(Math.round(c.durationMs)),
        },
        body: c.blob,
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      });
      if (res.ok) return "done";
      // Rate limited (6 a minute): wait, without using up an attempt. MAX_QUEUE still bounds it.
      if (res.status === 429) return "wait";
      if (PERMANENT.has(res.status)) {
        this.log(`audio: chunk refused (${res.status}), dropped`);
        return "drop";
      }
      return "retry";
    } catch {
      return "retry";
    }
  }

  /** Resolves once nothing is encoding, uploading or waiting to retry right away. */
  private idle(): Promise<void> {
    if (this.isIdle()) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }

  private isIdle(): boolean {
    return this.finishing === 0 && !this.uploading && (this.queue.length === 0 || this.closed);
  }

  private wakeIdle(): void {
    if (!this.isIdle()) return;
    const w = this.idleWaiters;
    this.idleWaiters = [];
    w.forEach((r) => r());
  }
}
