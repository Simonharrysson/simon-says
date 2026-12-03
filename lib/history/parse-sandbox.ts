import "server-only";
import path from "node:path";
import { Worker } from "node:worker_threads";

// Uploaded files are parsed in a worker thread that can be killed (security review of #118):
// pdf.js and mammoth run there with a heap limit, the whole read has a hard time limit, and the
// process's memory is watched while it runs (typed arrays live outside the heap limit, so a
// decompression bomb is caught by the watchdog). On any limit the worker is TERMINATED: its work
// stops and its memory is freed (a Promise.race timeout alone left pdf.js running).
// The worker gets the bytes and returns text only; it loads mammoth or unpdf from node_modules
// (both are serverExternalPackages, next.config.ts). Nothing in the file is ever executed.

export type SandboxJob = { kind: "pdf-text"; maxPages: number } | { kind: "docx-html" } | { kind: "docx-text" };

export class SandboxLimitError extends Error {
  constructor(readonly limit: "time" | "memory" | "worker") {
    super(`parse sandbox: ${limit} limit`);
    this.name = "SandboxLimitError";
  }
}

const MB = 1024 * 1024;

/**
 * Keeps both packages (and what they load) in the deployment's file trace: the worker loads them
 * from node_modules by name, which the tracer can't see. Never called.
 */
export const tracedPackages = () => [import("mammoth"), import("unpdf")];

// CommonJS, evaluated in the worker. Only the job's text goes back.
const WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const { createRequire } = require("node:module");
const { pathToFileURL } = require("node:url");
const req = createRequire(workerData.base);
(async () => {
  const { job, bytes } = workerData;
  if (job.kind === "pdf-text") {
    const { getDocumentProxy, extractText } = await import(pathToFileURL(req.resolve("unpdf")).href);
    const options = { enableXfa: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false, isEvalSupported: false };
    const pdf = await getDocumentProxy(new Uint8Array(bytes), options);
    try {
      if (pdf.numPages > job.maxPages) throw Object.assign(new Error("too many pages"), { name: "PagesError" });
      const out = await extractText(pdf, { mergePages: false });
      return out.text.join("\\n\\n");
    } finally {
      await pdf.cleanup().catch(() => undefined);
    }
  }
  const mammoth = req("mammoth");
  if (job.kind === "docx-html") {
    // Images are never read or inlined: an empty src, their bytes untouched.
    const res = await mammoth.convertToHtml({ buffer: Buffer.from(bytes) }, { convertImage: mammoth.images.imgElement(async () => ({ src: "" })), ignoreEmptyParagraphs: true });
    return res.value;
  }
  return (await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value;
})().then(
  (text) => parentPort.postMessage({ ok: true, text }),
  (err) => parentPort.postMessage({ ok: false, name: (err && err.name) || "Error" }),
);
`;

/** Another parse holds the instance's one slot for longer than the caller waits: "försök igen". */
export class SandboxBusyError extends Error {
  constructor() {
    super("parse sandbox: busy");
    this.name = "SandboxBusyError";
  }
}

// One parse worker per server instance at a time (Fluid compute shares an instance between
// requests): the memory watchdog's baseline is the whole process, so two parses at once could
// each see the other's memory. Others wait their turn, briefly; then they are told to retry.
let running = false;
const waiting: (() => void)[] = [];

function acquire(waitMs: number): Promise<void> {
  if (!running) {
    running = true;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const turn = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      const i = waiting.indexOf(turn);
      if (i >= 0) waiting.splice(i, 1);
      reject(new SandboxBusyError());
    }, waitMs);
    waiting.push(turn);
  });
}

function release(): void {
  const next = waiting.shift();
  if (next) next();
  else running = false;
}

export interface SandboxLimits {
  timeoutMs?: number;
  /** The worker's V8 heap. */
  heapMb?: number;
  /** How far the process's resident memory may grow while the worker runs. */
  memoryMb?: number;
  /** How long to wait for the instance's parse slot before SandboxBusyError. */
  waitMs?: number;
}

/**
 * Runs one parse in a fresh worker, one at a time per instance; resolves its text or rejects (a
 * SandboxLimitError on a limit, a SandboxBusyError when the slot stayed taken past `waitMs`).
 */
export async function parseInSandbox(job: SandboxJob, bytes: Uint8Array, limits: SandboxLimits = {}): Promise<string> {
  await acquire(limits.waitMs ?? 10_000);
  try {
    return await runWorker(job, bytes, limits);
  } finally {
    release();
  }
}

function runWorker(job: SandboxJob, bytes: Uint8Array, limits: SandboxLimits): Promise<string> {
  // The heap limits are the worker's own (V8 resourceLimits): they hold whatever the process does.
  const { timeoutMs = 20_000, heapMb = 256, memoryMb = 768 } = limits;
  return new Promise((resolve, reject) => {
    const baseline = process.memoryUsage.rss();
    let settled = false;
    const worker = new Worker(WORKER, {
      eval: true,
      workerData: { job, bytes, base: path.join(process.cwd(), "package.json") },
      resourceLimits: { maxOldGenerationSizeMb: heapMb, maxYoungGenerationSizeMb: 32, stackSizeMb: 4 },
      stdout: true,
      stderr: true,
    });
    // pdf.js's warnings stay in the worker (never the server log).
    worker.stdout.resume();
    worker.stderr.resume();
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watch);
      void worker.terminate();
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new SandboxLimitError("time"))), timeoutMs);
    const watch = setInterval(() => {
      if (process.memoryUsage.rss() - baseline > memoryMb * MB) finish(() => reject(new SandboxLimitError("memory")));
    }, 15);
    worker.on("message", (msg: { ok: boolean; text?: string; name?: string }) =>
      finish(() => (msg.ok ? resolve(String(msg.text ?? "")) : reject(Object.assign(new Error("parse failed"), { name: msg.name ?? "Error" })))),
    );
    // ERR_WORKER_OUT_OF_MEMORY (the heap limit) and any crash.
    worker.on("error", (err) => finish(() => reject((err as { code?: string }).code === "ERR_WORKER_OUT_OF_MEMORY" ? new SandboxLimitError("memory") : new SandboxLimitError("worker"))));
    worker.on("exit", () => finish(() => reject(new SandboxLimitError("worker"))));
  });
}
