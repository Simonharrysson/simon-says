import { verifyCron } from "@/lib/cron";
import { drainVoiceJobs } from "@/lib/voice/jobs";

export const dynamic = "force-dynamic";
// Scoring runs the speaker model in this function (lib/voice/embed.ts): up to ~4 minutes of work.
export const maxDuration = 300;

/**
 * Vercel Cron, every minute (`Authorization: Bearer $CRON_SECRET`): Röster (0081, 0106). Scores
 * the chunks whose lines are in (lib/voice/jobs.ts), and once a meeting has ended, again those that
 * got more lines since. Counts only in the log.
 */
export async function GET(request: Request) {
  if (!verifyCron(request)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const n = await drainVoiceJobs();
  if (n.scored || n.rescored || n.failed) console.log(`cron voice: ${JSON.stringify(n)}`);
  return Response.json(n);
}
