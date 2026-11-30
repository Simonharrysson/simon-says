import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody, send } from "./google";

// pyannoteAI, faked (PYANNOTE_API_URL=<fake>/pyannote): media upload, voiceprint and identify jobs,
// GET /jobs/{id}. Every job succeeds at once. A voiceprint is fictional filler; an identify job
// says the whole file is the FIRST voiceprint's voice at confidence 92 (the spec enrols one
// person), so the live page can show a recognised name. No audio is read or kept.

interface Job {
  kind: "voiceprint" | "identify";
  label?: string;
}

export class PyannoteFake {
  private jobs = new Map<string, Job>();
  private n = 0;
  /** What the app sent, for the specs (labels and urls only). */
  readonly calls: { kind: string; labels?: string[]; url?: string; webhook?: string }[] = [];

  constructor(private readonly base: () => string) {}

  async handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    // The presigned upload carries no key (like the real one); everything else needs ours.
    if (!path.startsWith("upload/") && req.headers.authorization !== "Bearer e2e") return send(res, 401, { message: "bad key" });
    const body = req.method === "POST" ? JSON.parse((await readBody(req)).toString() || "{}") : null;
    if (path === "media/input" && req.method === "POST") return send(res, 200, { url: `${this.base()}/pyannote/upload/${encodeURIComponent(String(body.url))}` });
    if (path.startsWith("upload/") && req.method === "PUT") {
      await readBody(req);
      res.writeHead(200);
      return void res.end();
    }
    if (path === "voiceprint" && req.method === "POST") {
      const id = `vp-${++this.n}`;
      this.jobs.set(id, { kind: "voiceprint" });
      this.calls.push({ kind: "voiceprint", url: body.url });
      return send(res, 200, { jobId: id, status: "created" });
    }
    if (path === "identify" && req.method === "POST") {
      const id = `id-${++this.n}`;
      const labels = (body.voiceprints as { label: string }[]).map((v) => v.label);
      this.jobs.set(id, { kind: "identify", label: labels[0] });
      this.calls.push({ kind: "identify", labels, url: String(body.url).split("?")[0], webhook: body.webhook });
      return send(res, 200, { jobId: id, status: "created" });
    }
    const m = path.match(/^jobs\/([^/]+)$/);
    if (m && req.method === "GET") {
      const job = this.jobs.get(m[1]);
      if (!job) return send(res, 404, { message: "no such job" });
      if (job.kind === "voiceprint") {
        const voiceprint = Buffer.from(Array.from({ length: 1024 }, (_, i) => (i * 7) % 251)).toString("base64");
        return send(res, 200, { jobId: m[1], status: "succeeded", output: { voiceprint } });
      }
      return send(res, 200, {
        jobId: m[1],
        status: "succeeded",
        output: {
          identification: [{ speaker: job.label, start: 0, end: 60, diarizationSpeaker: "SPEAKER_00", match: job.label }],
          voiceprints: [{ speaker: "SPEAKER_00", match: job.label, confidence: { [job.label!]: 92 } }],
          diarization: [{ speaker: "SPEAKER_00", start: 0, end: 60 }],
        },
      });
    }
    return send(res, 404, { message: `fake pyannote: no route ${req.method} ${path}` });
  }
}
