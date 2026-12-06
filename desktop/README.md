# Simon Says för Mac

The desktop app (plan: `docs/superpowers/plans/2026-12-06-desktop-app.md`, phase 1). An Electron shell around the web app at `https://simonsays.harrysson.co`: Dock app with normal windows, Swedish menus, a menu-bar icon, and sign-in through the system browser.

Its own package: its dependencies live in `desktop/node_modules` only. The web build, `tsc` and `vitest` at the repo root ignore this folder.

## Develop

```sh
cd desktop
npm ci
npm start                                   # against prod
SIMON_SAYS_URL=http://localhost:3000 npm start   # against `next dev`
npm test && npm run typecheck
npx electron scripts/smoke.cjs /tmp/shot.png    # window screenshot + menus/bridge report, then quits
```

## How it works

- **Window:** loads `/hem` from our origin. Position and size are remembered (`window-state.json` in the app's data folder). Back/forward: ⌘[ / ⌘], swipe, mouse side buttons.
- **Menus:** Arkiv (⌘N Nytt möte, ⇧⌘N Nytt fönster, ⌘K Sök, Logga in i webbläsaren), Redigera, Visa, Fönster.
  - ⌘N opens `/meetings/ny/<förening>` for the förening on screen, else `/meetings/ny` (the Privat space).
  - ⌘K goes to Hem and focuses its search field.
- **Menu-bar icon:** Öppna Simon Says, Starta inspelning (the new-meeting page for now), Avsluta.
- **Hardening:** `contextIsolation`, `sandbox`, no Node in the page, `webSecurity` on, no `<webview>`. The window may show our origin only (`will-navigate`, `will-redirect`, `setWindowOpenHandler`). Other http(s) links open in the default browser; any other scheme is dropped. The page gets `window.simonSays = { isApp: true, version }` and nothing else. Only the microphone (audio, never the camera) and the screen/tab share (the web recorder's call sound until phase 2, chosen in the macOS picker) are granted, to our origin only.
- **Google consent (Drive, calendar):** can't run inside the app. In the app, "Koppla kalender" and the Drive consent open the same page in the default browser (`/appen/webblasare?till=…`, `/appen/drive`), with the line "Öppnas i webbläsaren".
- **Sign-in:** Google refuses embedded web views, so pressing "Logga in med Google" in the app (or Arkiv → Logga in i webbläsaren) opens the system browser instead:
  1. The app makes a random PKCE verifier and opens `/appen/logga-in?c=<SHA-256 challenge>`.
  2. The person signs in there as usual and confirms "Logga in i Simon Says-appen som …?".
  3. The site mints a one-time code (`POST /api/desktop/auth/code`: same-origin only, signed in, rate-limited, 120 s, stored hashed, migration 0103) and opens `simonsays://auth?code=…`.
  4. The app posts code + verifier to `/api/desktop/auth/redeem` inside its own window. The server spends the code, checks the verifier, and makes a normal Supabase session in the app's cookie jar. A deep link without the verifier is useless.
- **Updates:** electron-updater, `generic` provider, feed = `https://ubwygyhhzx7ekxo8.public.blob.vercel-storage.com/desktop/mac/` (the public Vercel Blob store `simonsays-desktop`; `UPDATE_FEED_URL` in `src/config.ts`, the same URL in `electron-builder.yml` and `scripts/publish.mjs`, checked by `test/update-feed.test.ts`). Checks at launch and every 6 h, downloads quietly, installs on quit; the menu-bar menu then offers "Starta om och uppdatera". Off when not packaged.

## Build

Signing and notarisation come only from the keychain and the environment. Nothing secret is in the repo.

Done: the **Developer ID Application** certificate is in the login keychain (`security find-identity -v -p codesigning` shows its name; pass it as `CSC_NAME`, without the "Developer ID Application: " prefix).

Left for Simon, once: store the notarisation credentials in the keychain under the profile name `simonsays-notary` (use an app-specific password from appleid.apple.com):

```sh
xcrun notarytool store-credentials simonsays-notary --apple-id <your Apple ID> --team-id <team id>
```

Then this one command builds the signed, notarised DMG and zip (arm64 and x64) into `desktop/dist/`:

```sh
cd desktop && CSC_NAME="<name of the Developer ID Application certificate>" npm run dist
```

`scripts/dist.mjs` notarises when the `simonsays-notary` profile exists: electron-builder notarises and staples the app, then the script notarises and staples each dmg too (stapling changes the file, so it also rewrites that dmg's sha512/size in `latest-mac.yml` and its blockmap). Without it, the build is signed but not notarised (Gatekeeper then says "Unnotarized"). `npm run dist:local` builds arm64 only. To build unsigned, set `CSC_IDENTITY_AUTO_DISCOVERY=false`.

## Publish an update

1. Bump `version` in `desktop/package.json`, then run `npm run dist` as above.
2. Upload: `npm run upload -- --dry-run` lists the files; `npm run upload` uploads the dmg, zip and blockmaps to the Vercel Blob store `simonsays-desktop` under `desktop/mac/`, then `latest-mac.yml` last. The script reads `BLOB_READ_WRITE_TOKEN` only from `~/simon-says-private/.env` (no environment fallback) and never prints it. Big files go up as multipart uploads.

`npm run upload` refuses unless every built app passes `codesign --verify --deep --strict`, `spctl -a -t exec` and `xcrun stapler validate` (and each dmg is stapled), so only a notarised build goes out. It also refuses unless `latest-mac.yml` is for the version in `package.json`, names only files it is uploading, and every sha512 in it matches the file in `dist/`. A version's files are never overwritten: before uploading anything it checks each one with `head`. A file already stored with the same size and sha512 (a retry after a partial upload) is skipped; any other stored file refuses the release and names the blobs (bump the version, or, only if that version never reached anyone, delete exactly those blobs and run again). Uploads use `allowOverwrite: false`; bump the version for every release. Only `latest-mac.yml` is replaced (cached 60 s; versioned files a year).

**Old bucket:** updates used to live in the public Supabase Storage bucket `desktop` (migration 0103). Its 50 MiB upload limit is below the ~120 MB dmg and zip, so hosting moved to Vercel Blob. The bucket is left in place but no longer used.

Apps that are already installed pick the update up within 6 h, or at their next launch.
