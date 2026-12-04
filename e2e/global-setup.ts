import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { request, type FullConfig } from "@playwright/test";
import { ADMIN_EMAIL, APP_URL, STORAGE_ADMIN } from "./env";

// Before any spec: compile the routes once (next dev compiles on first request, which would
// otherwise eat the first specs' timeouts), and sign in the shared admin once (storage state).

const WARM = [
  "/",
  "/login",
  "/integritet",
  "/trygghet",
  "/orgs",
  "/foretag",
  "/installningar",
  "/orgs/00000000-0000-4000-8000-000000000000",
  "/orgs/00000000-0000-4000-8000-000000000000/kom-igang",
  "/orgs/00000000-0000-4000-8000-000000000000/forbered",
  "/orgs/00000000-0000-4000-8000-000000000000/protokoll",
  "/meetings/ny/00000000-0000-4000-8000-000000000000",
  "/meetings/00000000-0000-4000-8000-000000000000",
  "/join/e2e-warmup-code",
  // API routes compile on first request too (a GET is enough: 405 or 404, but compiled). The
  // import's estimate took 14 s to compile under the parallel specs, past a 15 s expect.
  "/api/orgs/00000000-0000-4000-8000-000000000000/history/drive",
  "/api/orgs/00000000-0000-4000-8000-000000000000/history/estimate",
  "/api/orgs/00000000-0000-4000-8000-000000000000/history/import",
  "/api/orgs/00000000-0000-4000-8000-000000000000/history/jobs",
  "/api/orgs/00000000-0000-4000-8000-000000000000/prepare",
  "/api/orgs/00000000-0000-4000-8000-000000000000/forbered",
  // Every other page and API route the specs reach. One compiled mid-run costs its first caller
  // seconds (8-12 s seen under four workers), on whichever spec happens to hit it first.
  "/hem",
  "/privat",
  "/privat/00000000-0000-4000-8000-000000000000",
  "/privat/mote/00000000-0000-4000-8000-000000000000",
  "/mejl",
  "/status",
  "/koppla",
  "/admin",
  "/admin/ljud/00000000-0000-4000-8000-000000000000",
  "/orgs/00000000-0000-4000-8000-000000000000/installningar",
  "/orgs/00000000-0000-4000-8000-000000000000/kund/00000000-0000-4000-8000-000000000000",
  "/orgs/00000000-0000-4000-8000-000000000000/mote/00000000-0000-4000-8000-000000000000",
  "/orgs/00000000-0000-4000-8000-000000000000/vem",
  "/in/e2e-warmup-token",
  "/api/mcp",
  "/api/google/picker-token",
  "/api/voice/enrol",
  "/api/meetings",
  "/api/meetings/test",
  ...["", "/audio", "/corrections", "/doc-access", "/end", "/google-export", "/heartbeat", "/pause", "/resume", "/segments", "/share-link", "/speakers", "/tasks", "/tips", "/token"].map(
    (p) => `/api/meetings/00000000-0000-4000-8000-000000000000${p}`,
  ),
  ...["", "/agenda-candidates", "/board-from-website", "/format", "/formats", "/formats/propose", "/formats/stadgar", "/goals", "/goals/00000000-0000-4000-8000-000000000000", "/goals/suggestions/00000000-0000-4000-8000-000000000000", "/history", "/history/upload", "/invites", "/briefs", "/customers/done", "/customers/00000000-0000-4000-8000-000000000000", "/customers/00000000-0000-4000-8000-000000000000/logo", "/logo", "/meeting-folder", "/onboarding/formats", "/onboarding/stadgar", "/task-fields", "/templates", "/templates/00000000-0000-4000-8000-000000000000"].map(
    (p) => `/api/orgs/00000000-0000-4000-8000-000000000000${p}`,
  ),
  "/api/orgs/00000000-0000-4000-8000-000000000000/mote/00000000-0000-4000-8000-000000000000/ladda-ner",
  "/api/mina-uppgifter/klart",
  "/api/mina-uppgifter/overlamning",
];

/** GET routes that act on their link (an invite click, a sign-out of sorts): warmed signed out, never followed. */
const WARM_SIGNED_OUT = ["/r/e2e-warmup-token", "/p/e2e-warmup-token", "/p/vanta", "/in/e2e-warmup-token/klar", "/api/mejl/avsluta", "/api/inbjudan/klick"];
// Cron routes refuse without CRON_SECRET (a 401 still compiles them).
const WARM_CRON = ["alarm", "audio", "brief", "finalize", "import"].map((c) => `/api/cron/${c}`);

/** At most `n` requests at a time: a burst of ~80 compiles at once starves the dev server. */
async function pool(paths: string[], n: number, get: (path: string) => Promise<unknown>): Promise<void> {
  const queue = [...paths];
  await Promise.all(Array.from({ length: n }, async () => {
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) await get(path).catch(() => null);
  }));
}

export default async function globalSetup(_config: FullConfig): Promise<void> {
  const ctx = await request.newContext({ baseURL: APP_URL });
  if (process.env.E2E_NO_DB === "1") {
    // No local stack (docs/testing.md): only the public pages run, signed out; warm those.
    await Promise.all(["/", "/login", "/integritet", "/trygghet"].map((path) => ctx.get(path, { timeout: 180_000, failOnStatusCode: false }).catch(() => null)));
    mkdirSync(dirname(STORAGE_ADMIN), { recursive: true });
    await ctx.storageState({ path: STORAGE_ADMIN });
    await ctx.dispose();
    return;
  }
  if (process.env.E2E_PROD) {
    // A production build (the opt-in capture spec): the test sign-in route is off there by
    // design (lib/e2e/guard.ts), so the capture signs in on its own; nothing to compile.
    mkdirSync(dirname(STORAGE_ADMIN), { recursive: true });
    await ctx.storageState({ path: STORAGE_ADMIN });
    await ctx.dispose();
    return;
  }
  const started = Date.now();
  // Signed in, so the app pages compile their real code paths (not just the login redirect).
  // The shared admin stands for an existing user who granted Drive at sign-in before (`legacy=1`):
  // their stored token keeps working. Fresh users (`signedIn`) sign in with identity only.
  const login = await ctx.get(`/api/e2e/login?email=${encodeURIComponent(ADMIN_EMAIL)}&next=/orgs&legacy=1`, { maxRedirects: 0 });
  if (login.status() !== 307 && login.status() !== 302) throw new Error(`e2e: admin sign-in failed: ${login.status()} ${await login.text()}`);
  const out = await request.newContext({ baseURL: APP_URL });
  await Promise.all([
    pool(WARM, 6, (path) => ctx.get(path, { timeout: 180_000, failOnStatusCode: false })),
    pool([...WARM_SIGNED_OUT, ...WARM_CRON], 2, (path) => out.get(path, { timeout: 180_000, failOnStatusCode: false, maxRedirects: 0 })),
  ]);
  await out.dispose();
  console.log(`e2e: routes warm in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  mkdirSync(dirname(STORAGE_ADMIN), { recursive: true });
  await ctx.storageState({ path: STORAGE_ADMIN });
  await ctx.dispose();
}
