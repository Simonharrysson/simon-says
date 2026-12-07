import { defineConfig } from "@playwright/test";
import { APP_URL, e2eEnv, FAKE_URL } from "./e2e/env";

// The desktop app's harness (docs/testing.md "Desktop app"): the real Electron app (desktop/)
// driven by Playwright. `npm run e2e:desktop`.
//
// - Default: the app against a local server (fakes + the local Supabase, as `npm run e2e`), signed
//   in as a fresh test user. E2E_PROD=1 runs a production build (prefetching and the client cache
//   as in production): use it for timings.
// - DESKTOP_URL=<url>: the app against that site, signed out only (no server is started and no one
//   is signed in; the signed-in specs skip). Never a real account.

const CI = Boolean(process.env.CI);
const external = process.env.DESKTOP_URL;
const env = external ? {} : e2eEnv();

export default defineConfig({
  testDir: "e2e/desktop",
  outputDir: "test-results/desktop-run",
  // One app at a time: each launch is a whole Electron, and timings need a quiet machine.
  workers: 1,
  fullyParallel: false,
  // One retry: an Electron launch on a shared CI runner now and then times out.
  retries: 1,
  forbidOnly: CI,
  timeout: 240_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: { trace: "retain-on-failure" },
  webServer: external
    ? undefined
    : [
        {
          command: "npx tsx --conditions=react-server e2e/fakes/server.ts",
          url: `${FAKE_URL}/__e2e/health`,
          env,
          reuseExistingServer: !CI,
          stdout: "ignore",
          stderr: "pipe",
        },
        {
          command: process.env.E2E_PROD
            ? `npx next build && npx next start --port ${new URL(APP_URL).port} --hostname 127.0.0.1`
            : `npx next dev --port ${new URL(APP_URL).port} --hostname 127.0.0.1`,
          url: `${APP_URL}/api/health`,
          env,
          timeout: process.env.E2E_PROD ? 600_000 : 240_000,
          reuseExistingServer: !CI,
          stdout: CI ? "pipe" : "ignore",
          stderr: "pipe",
        },
      ],
});
