/**
 * One-off (0076): turn every stored org logo from before 0076 into the square icon, with the
 * background its own pixels call for, the old file kept as the original (lib/orgs/icon-backfill.ts).
 * Idempotent; safe to re-run. Run once against prod after the migration:
 *
 *   SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… npx tsx --conditions=react-server scripts/backfill-org-icons.ts [--dry-run]
 *
 * Prints one line per org and a summary. Never prints the key.
 */
import { createClient } from "@supabase/supabase-js";
import { backfillOrgIcons } from "@/lib/orgs/icon-backfill";

async function main() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  const dryRun = process.argv.includes("--dry-run");
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const sum = await backfillOrgIcons(db, { dryRun, log: (line) => console.log(line) });
  console.log(`${dryRun ? "dry run: " : ""}done ${sum.done}, skipped ${sum.skipped}, failed ${sum.failed}`);
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
