import { embed, warmUp } from "@/lib/voice/embed";

// TEMPORARY (removed before merge): measures the speaker model's cold start and speed on a preview
// deployment. Synthetic signal only; answers 404 anywhere but a preview.
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const bootedAt = Date.now();
let calls = 0;

function tone(seconds: number): Float32Array {
  const pcm = new Float32Array(seconds * 16_000);
  for (let i = 0; i < pcm.length; i++) {
    const t = i / 16_000;
    pcm[i] = 0.2 * Math.sin(2 * Math.PI * (140 + 15 * Math.sin(2 * Math.PI * 0.7 * t)) * t) * (t % 0.25 < 0.22 ? 1 : 0.1);
  }
  return pcm;
}

export async function GET() {
  if (process.env.VERCEL_ENV !== "preview") return new Response("not found", { status: 404 });
  calls++;
  const loadMs = await warmUp();
  const out: Record<string, number> = { calls, sinceBootMs: Date.now() - bootedAt, loadMs, cpus: (await import("node:os")).availableParallelism() };
  for (const s of [3, 10, 20]) {
    const pcm = tone(s);
    const t = performance.now();
    await embed(pcm);
    out[`embed${s}sMs`] = Math.round(performance.now() - t);
  }
  out.rssMb = Math.round(process.memoryUsage().rss / 1e6);
  return Response.json(out, { headers: { "cache-control": "no-store" } });
}
