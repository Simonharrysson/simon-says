# Testing

| Layer | Command | What it covers |
| --- | --- | --- |
| Unit and API | `npm test` (vitest) | Pure logic, route handlers with mocks; DB tests (everything under `tests/`, the `db` project: one file at a time, they share one stack) against the local Supabase (skipped without it, required in CI) |
| Feature suite | `npm run suite` | Scripted Claude through the real engine into `test/docsim` Docs, one scorecard row per feature |
| E2E | `npm run e2e` (Playwright) | Real user flows clicked through in Chromium against the real app |

## E2E

The real app runs under `next dev` on `http://127.0.0.1:3100` against the **local Supabase**.
Every external service is faked; nothing reaches Google, Anthropic or ElevenLabs.

### Run it

```sh
supabase start && supabase db reset      # needs Docker
npx playwright install chromium          # once (or E2E_CHANNEL=chrome to use installed Chrome)
npm run e2e                              # whole suite, desktop + phone (390 px)
npx playwright test live --project=desktop --headed   # one file, watching
npx playwright show-report               # after a failure: traces, screenshots, page snapshots
```

Playwright starts both servers (`playwright.config.ts` → `webServer`). The local stack's
sign-in rate limits (`[auth.rate_limit]` in `supabase/config.toml`, 30 per 5 min) are lower
than a full run needs; CI lifts them for its own stack (`sed` in the `e2e` job). Locally, raise
`token_verifications` and `sign_in_sign_ups` before `supabase start` if a run hits them.
Pages without a database (landing, login, integritet) run without the stack:
`E2E_NO_DB=1 npx playwright test public`.

CI: the five `e2e-shard` jobs in `.github/workflows/ci.yml` each start their own Supabase, run one
shard of the suite with 4 workers and upload `playwright-report/` and `test-results/` (traces) as
an artifact; the `e2e` job is the required check over all shards.

Draft PRs run only `check`: the shards run when the PR is marked ready (`gh pr ready`), and on
every push to v1/main. A newer push to a PR cancels its older run. Mark a PR ready before shipping;
the `e2e` check then runs once on the final code.

### Keeping it stable (why the shards were flaky)

The suite runs against `next dev`, not a production build: the e2e mode (`lib/e2e/guard.ts`) is
off under `NODE_ENV=production` by design. Under `next dev` with parallel workers, three things
made tests flaky, and the rules below keep them out:

- **Pre-warm every route.** `next dev` compiles a route on its first request (8–12 s under four
  workers). `e2e/global-setup.ts` requests every page and API route once before any spec. When
  you add a route, add it to `WARM` there (`WARM_SIGNED_OUT` for a GET that acts on its link).
- **No HMR reloads.** Each compile, on any route and in any worker, was broadcast over the HMR socket to every
  open page as a Fast Refresh or server component refresh. That re-rendered pages mid-test and
  dropped client state (an open menu, a half-filled form, focus). `guardContext` in
  `e2e/fixtures.ts` relays the socket but drops those rebuild messages. Don't block the socket
  outright: React's debug channel uses it too, and pages stop hydrating without it.
- **Keep every test well under its timeout.** Aim for under half. A long flow becomes several
  tests that each set up their own org (seed via the service role, as `seedCompany` in
  `foretag.spec.ts` does), keeping every assertion. Don't raise timeouts or retries to get a
  slow test to pass.
- **Balanced shards.** Playwright's `--shard` cuts the alphabetical list into equal counts, which
  put most of the long flows in shard 1 (19 min against 7 and 10). `e2e/shard.mjs` assigns whole
  files by duration from `e2e/durations.json`. After a big change, refresh that file from a CI
  run's per-test times. A file that isn't listed counts as 60 s.

### How the fakes work

`e2e/fakes/server.ts` is one process (port 4010, ElevenLabs on 4011), started by Playwright:

- **Google** (`E2E_GOOGLE_ROOT`): the OAuth token endpoint, Docs v1 (`documents.get`,
  `batchUpdate`) and the Drive v3 calls the app makes (files create/get/list/update/export,
  permissions). Each Doc tab is a `test/docsim` Doc, so the measured Docs behaviour applies;
  `writeControl.requiredRevisionId` is enforced; an unmodelled request is a 400 like Google's.
  The app's Docs/Drive clients and the token refresh use this root only in the e2e mode.
- **Claude** (`ANTHROPIC_BASE_URL`): `/v1/messages`, streamed as SSE. Calls are recognised by
  their system prompt and answered with fixed schema-valid JSON (`SCRIPTED` in
  `e2e/fakes/claude.ts`: the notes decision/action, goals, names, protocol extracts). An
  unknown prompt is a 500 and is logged.
- **ElevenLabs** (`ELEVENLABS_WS_URL`): `scripts/fake-elevenlabs.ts`, one scripted line per
  second of audio. Chromium's fake microphone (`--use-fake-device-for-media-stream`) plays a
  tone, so the live page really records and streams.
- **Mail** (`E2E_MAIL_URL`): a Resend-shaped `POST /resend/emails` that records every mail
  (`fake.mail(to)`); an address with `+fail` is refused (422), `+slow` gets a 500 (uncertain).
  `defaultMailer()` uses it only in the e2e mode, so no real provider is ever called.
- Fake ElevenLabs sessions are stored as `kind = 'test'` (the token route's dev path), so their
  name round never reads the förening's people list; summary specs take attendance from seeded
  Närvarande lines instead.
- **Sign-in**: "Logga in med Google" runs the real server action; the browser's request to
  Supabase's `/auth/v1/authorize` is answered by the spec (`e2e/fixtures.ts`) with a redirect
  to `GET /api/e2e/login?email=…@e2e.test&next=…`, which signs the user in with a magic link.
  Like a real sign-in (identity only) it stores no Google token; `&legacy=1` (the shared admin in
  `global-setup.ts`, `signedIn(email, next, { legacy: true })`) stands for a user who granted
  Drive at sign-in before. The Picker's moment-of-use Drive consent (`atkomst=drivefil`) is
  answered the same way (`&drivefil=1`, back with `?drivefil=ok`). `nextLogin.cancel = true`
  instead returns Google's "cancelled" to the real `/auth/callback`.
- **The org's Drive account** (Google's own code flow, "Spara i Google Docs"): the fake's consent
  screen answers for `login_hint` (else `styrelsen@forening.e2e.test`); an address with `+deny`
  cancels. `fake.authorizations(account)` lists what the app asked Google for (scope, hint, flags).
- **Google Picker**: `https://apis.google.com/js/api.js` is answered with `e2e/fakes/picker.js`;
  `queuePick(page, files)` sets what the next Picker "picks".
- **Control API** (`http://127.0.0.1:4010/__e2e/…`): create Drive files and Docs, read a Doc's
  text, list Claude calls. Wrapped by `fake` in `e2e/fixtures.ts`.
- **No real internet**: every request from the browser to a non-loopback host is aborted and
  fails the test.

### The test mode can never run in production

`/api/e2e/login`, `E2E_GOOGLE_ROOT` and `E2E_MAIL_URL` work only when `lib/e2e/guard.ts` `e2eMode()` holds:
`E2E_TEST_MODE=1`, `NODE_ENV` not `production` (every `next build`/`next start` and Vercel
deployment), not on Vercel (`VERCEL`/`VERCEL_ENV` unset), and `SUPABASE_URL` a loopback host
(the hosted project is refused). Otherwise the route is a 404 and the root is ignored.
`lib/e2e/guard.test.ts` covers the matrix.

### Add a spec

1. Create `e2e/specs/<flow>.spec.ts` and import `test`, `expect` from `../fixtures`.
2. Seed what the flow needs with the service role, never through another flow's UI:
   `seedOrg({ people, members })` (a fresh förening per test, the shared admin as admin),
   `seedMeeting(db, org, { items })`, `fake.createDoc(...)`.
3. Tests run as the shared admin (`admin@e2e.test`, storage state from `e2e/global-setup.ts`).
   For someone else: `signedIn(email, path)` (a second browser) or
   `test.use({ storageState: { cookies: [], origins: [] } })` plus `nextLogin.email`.
4. Use roles and Swedish labels (`getByRole("button", { name: "Starta mötet" })`), assert
   what the user sees, and check the Doc through `fake.docText(id)`.
5. Call `expectAccessible(page)` on new pages and dialogs (fails on serious/critical axe).
6. Tag the title `@phone` to also run it at 390 px.
7. A test that fails because the app is wrong is a bug: report it, don't bend the test.

- CI runs 7 shards with 2 workers each: a GitHub runner has 2 cores and also runs `next dev` and Supabase; 4 browsers per runner starved it and made tests time out at random.

## Desktop app

`npm run e2e:desktop` drives the real Mac app (`desktop/`, Electron) with Playwright's Electron
support (`playwright.desktop.config.ts`, specs in `e2e/desktop/`). It needs the app's own
dependencies once (`npm --prefix desktop ci`, which downloads Electron) and builds `desktop/out`
itself. Each launch gets a temporary data folder and registers no `simonsays://` handler
(`testHarness` in `desktop/src/config.ts`, unpackaged builds only), so an installed app is never
touched.

```sh
npm run e2e:desktop                                   # local stack + next dev, signed in as a test user
E2E_PROD=1 npm run e2e:desktop                        # a production build: use this for timings
DESKTOP_URL=https://simonsays.harrysson.co npm run e2e:desktop   # any site, signed-out specs only
```

Helpers (`e2e/desktop/harness.ts`): `launchDesktop(url)`, `signInDesktop` (a test user's session
from `e2e/session.ts`, local Supabase only), `shot` (screenshot), `readDom` (URL, h1, the main
area's accessibility tree), `timeSwitch` (click to ready on the page's own clock, plus the RSC
navigations, prefetches and requests the switch made) and `report`. The rail spec writes
`test-results/desktop/timings.json`: first visit, revisit within 30 s, and revisit after 35 s.

The server pays a production-like database round trip (30 ms: `e2e/fakes/slow-db.ts` sits between
the app and the local stack; `E2E_DB_RTT_MS=0` turns it off), and the app prints one `perf <page>`
line per org page render (`PERF_LOG=1`, `lib/perf/log.ts`). `speed.spec.ts` runs the window at 4x
CPU slowdown with 80 ms of added round trip (`E2E_CPU_SLOWDOWN`, `E2E_NET_RTT_MS`) and checks how
instant it feels: no long task while hovering the rail, rapid Privat/Hem clicks each land and the
last one wins, an org page from the switcher or Organisationer shows from memory, and one older than
30 s is usable at once (only its live meeting controls wait, for about one server round trip). Its
numbers go to `test-results/desktop/speed-*.json`.

CI: the `desktop-e2e` job runs it on Linux under `xvfb-run` against a production build (not a
required check) and uploads the timings.

