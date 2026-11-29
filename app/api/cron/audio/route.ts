import { cleanupExpiredAudio } from "@/lib/audio/storage";
import { verifyCron } from "@/lib/cron";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Vercel Cron, daily 03:30 UTC (`Authorization: Bearer $CRON_SECRET`): saved meeting audio (0079)
 * is deleted 90 days after its meeting ended, and at once if its meeting (or org) is gone.
 */
export async function GET(request: Request) {
  if (!verifyCron(request)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const result = await cleanupExpiredAudio();
  console.log(`cron audio: objects deleted=${result.objectsDeleted} rows deleted=${result.rowsDeleted}`);
  return Response.json(result);
}
