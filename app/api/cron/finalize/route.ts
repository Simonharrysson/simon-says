import { verifyCron } from "@/lib/cron";
import { deleteExpiredImportTokens } from "@/lib/google/client";
import { drainForetagQueues } from "@/lib/foretag/reconcile";
import { finalizeSweep } from "@/lib/meetings/tick";
import { drainVoiceJobs } from "@/lib/voice/jobs";
import { pruneVoiceTests } from "@/lib/voice/self-test";
import { drainDrift } from "@/lib/segments/drift-fix";

export const dynamic = "force-dynamic";
// Final passes of meetings nobody is connected to any more run inside this request.
export const maxDuration = 300;

/**
 * Vercel Cron, every 5 min (`Authorization: Bearer $CRON_SECRET`): close expired ElevenLabs
 * sessions, end meetings no tab is connected to (presence) and stuck ones, resume paused Docs, tick leftover segments; delete import read grants older than 24 h;
 * reconcile Företag companies changed outside the app's actions and revoke a deleted account's Doc access (0053);
 * drain the voice-recognition jobs (0081), delete voice-test notes older than two days (0102), and the drift guard's waiting lines (0088).
 */
export async function GET(request: Request) {
  if (!verifyCron(request)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const summary = await finalizeSweep();
  console.log(`cron finalize: ${JSON.stringify(summary)}`);
  // The protocol import's read access lives 24 h (0034); never let this break the sweep.
  await deleteExpiredImportTokens().then(
    (n) => n && console.log(`cron finalize: ${n} expired import grants deleted`),
    (err) => console.error(`cron finalize: import grants: ${(err as Error).message}`.slice(0, 200)),
  );
  // Företag (0053): never let this break the sweep either.
  await drainForetagQueues().then(
    (n) => (n.orgs || n.revocations) && console.log(`cron finalize: foretag ${JSON.stringify(n)}`),
    (err) => console.error(`cron finalize: foretag queues: ${(err as Error).message}`.slice(0, 200)),
  );
  // Röster (0081): submit queued chunks and collect results a lost webhook left. Never breaks the sweep.
  await drainVoiceJobs().then(
    (n) => (n.submitted || n.applied || n.failed) && console.log(`cron finalize: voices ${JSON.stringify(n)}`),
    (err) => console.error(`cron finalize: voices: ${(err as Error).message}`.slice(0, 200)),
  );
  // "Testa" (0102): who tested when is kept two days, for the daily limit. Never breaks the sweep.
  await pruneVoiceTests().then(
    (n) => n && console.log(`cron finalize: ${n} old voice tests deleted`),
    (err) => console.error(`cron finalize: voice tests: ${(err as Error).message}`.slice(0, 200)),
  );
  // Drift guard (0088): lines whose audio arrived after the routes' own pass. Never breaks the sweep.
  await drainDrift().then(
    (n) => (n.fixed || n.kept || n.skipped || n.failed) && console.log(`cron finalize: drift ${JSON.stringify(n)}`),
    (err) => console.error(`cron finalize: drift: ${(err as Error).message}`.slice(0, 200)),
  );
  return Response.json(summary);
}
