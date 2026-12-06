# Simon Says desktop app: design and plan

Decided with Simon on 2026-12-06. Build it in phases. Each phase is one PR, goes live, and is checked before the next starts.

## Why
Simon wants Simon Says to be a dedicated app like iTerm or Chrome: a Dock app with its own windows, plus a shortcut in the menu bar. All product UI lives in the app. The website becomes a landing page with a download button. The app also gives us what a browser can't:
- one-click recording of the mic plus the computer's sound, with no tab-sharing picker;
- speaker names read from the call app itself;
- noticing when a call starts and stops.

The idea comes from Yogurt (FrigadeHQ/yogurt, MIT; research summary below).

## Decisions (Simon)
- **The app is a real desktop app.** Dock icon, normal windows, keyboard shortcuts, plus a menu-bar shortcut. A menu-bar-only app is not enough.
- **The web shows only a landing page and a download** once the app works. It is inspired by Yogurt's landing page: structure, calm, how it explains. We never copy their text, images or design one-to-one.
- **A speaker name read from the call app counts as 100 % certain.** It sits in `lib/voice/precedence.ts` below a person's own naming only. A line counts as named when one person is marked as speaking for more than 50 % of it (Yogurt's rule). Otherwise the line gets no name from this source. Decided 2026-12-06; this changes an identity rule, so it gets a security review.
- **Signing:** Simon has an Apple Developer ID. Ship a signed, notarised DMG outside the App Store. The App Store can't allow Accessibility.

## Approach
- **Shell: Electron.** It loads the existing Next.js UI from `https://simonsays.harrysson.co` in a `BrowserWindow`. There is no UI rewrite, and every web improvement ships to the app at once. Preload exposes a small `window.simonSays` bridge (recording state, permissions, call events). Context isolation is on, Node is off in the renderer, and navigation is allow-listed to our own origin.
- **Native helpers in Swift**, spawned by Electron and speaking JSON lines plus PCM on stdout, as Yogurt does:
  - `ss-audio`: mic (AVAudioEngine, voice processing off) plus system audio through a Core Audio process tap. Port from `~/pocket-ai/mac/Sources/PocketAI/{MicRecorder,SystemAudioTap}.swift`. Needs macOS 14.4+.
  - `ss-callwatch`: a read-only Accessibility reader for the active speaker and participants in Meet (any browser), Zoom and Teams, every 400 ms. Ported from Yogurt's `app/native/yogurt-mac/main.swift` and `app/src/main/callNames/{parse,attribute,index}.ts`. Keep the MIT notice.
  - `ss-detect`: watches which app uses the mic, to offer "Spela in?" and stop when the call ends (Yogurt `detect.ts`).
- **Server stays the source of truth.** The app streams audio to the existing endpoints with `channel` mic/tab (migration 0097 already exists). It also sends **raw timestamped readings** (who was marked speaking, participants, which side is "me"), never names. The server does the attribution, so the evidence is stored and can be recomputed.
- **Sign-in:** Google through the system browser, then a deep link `simonsays://auth?code=…` back into the app. The session goes into the app's own cookie jar. A device token is used for the native helpers' uploads; they get no cookies.

## Phases (each one PR, ships before the next)

### 1. App shell (Simon can use it right away)
- [ ] New `desktop/` package in the repo with Electron and electron-builder. Main window loads `/hem`.
- [ ] Window, Dock and menus: standard macOS menus (Arkiv, Redigera, Visa, Fönster), ⌘N new meeting, ⌘K search, back/forward, restore window position.
- [ ] Menu-bar icon (Tray) with "Öppna Simon Says", "Starta inspelning" (opens the meeting page for now) and "Avsluta".
- [ ] Sign-in through the system browser and a `simonsays://` deep link. Add the server route that mints a one-time code. **Security review.**
- [ ] Hardening: contextIsolation, sandbox, no nodeIntegration, allow-listed navigation, external links open in the default browser, CSP unchanged.
- [ ] Signed with the Developer ID, notarised, DMG. Auto-update via electron-updater from GitHub Releases.
- [ ] Done when: Simon installs the DMG, signs in, uses Hem and meetings in the app, and the app updates itself from a test release.

### 2. Recording inside the app
- [ ] Port `ss-audio` from Pocket AI. Electron spawns it, gets 16 kHz PCM for mic and system, and streams both to Simon Says. Either reuse the browser path's realtime STT token flow and `/api/meetings/[id]/audio` (accept the app's format, or encode to WebM/Opus in the helper), or add a device-token-authenticated variant. Decide while reading `lib/audio/upload.ts` and `app/api/meetings/[id]/audio/route.ts`.
- [ ] Permissions screen with deep links into System Settings for Microphone and System Audio Recording (Yogurt `permissions.ts`).
- [ ] The web page's record button uses the app bridge when it runs in the app, with no tab picker; it falls back to the browser path otherwise.
- [ ] Done when: a call recorded in the app gives mic and tab segments, the same notes as today and saved audio. Checked with a real Meet call.

### 3. Names from Meet, Zoom and Teams
- [ ] Port `ss-callwatch` and the attribution rules. Readings are timestamped on the wall clock and shifted by the audio start plus 750 ms. A reading holds at most 2 s. "Steady" marks are dropped. With exactly one other person, everything on the tab side is theirs.
- [ ] New endpoint plus additive migration for raw call readings. Service-role writes, RLS, deleted with the meeting.
- [ ] Precedence: a call-app name is certain (Simon's decision), below a person's own naming. The bench gets a `--names prod` path for it. **Security review**: an identity rule changes.
- [ ] The Accessibility permission step, explained honestly ("läser bara vem som pratar i mötesfönstret").
- [ ] Done when: in a real 3-person Meet call, the tab-side lines carry the right names, and the bench owner score rises on a recorded call.

### 4. Call detection
- [ ] `ss-detect`: when Meet, Zoom or Teams takes the mic, show a notification "Spela in?" and offer to stop when the call ends. Gentle: easy to turn off in Konto.

### 5. Landing page and download
- [ ] New `/` landing page inspired by Yogurt (our own copy, art and brand): what it does, privacy, a download button for the DMG (latest GitHub Release), and a short FAQ. Terse copy, light and dark, 390 and 1440 px, no double borders.

### 6. Web is landing only
- [ ] Once Simon has used the app for a while: signed-in pages in a normal browser show "Öppna i appen / Ladda ner", while the app keeps working. Share links (`/p/…`), invites (`/join`) and email links stay on the web.

## Rules for every phase
- Its own worktree and agent. Tests and CI green. A review, plus a security review for auth, identity, permissions or new endpoints. A fix round, then a re-check.
- Merge to v1 one at a time. Migrations dry-run, apply, record. Deploy. Verify in Simon's Chrome (web) and on his Mac (app).
- No real meeting content in code, fixtures or prompts. Secrets only in `~/simon-says-private/.env`. Signing credentials stay in Simon's keychain, never in the repo.

## Open questions (decide during the phase)
- Phase 2: the app's audio format for the existing upload route (WebM/Opus in the helper is simplest).
- Phase 1: GitHub Releases or another host for updates (the repo is private, so electron-updater needs a token or a public releases repo).
- Phase 6: whether Windows users get anything (Yogurt supports it; we start with Mac only).

## Yogurt research summary (2026-12-06)
- **Audio:** AVAudioEngine for the mic, Core Audio process tap (`CATapDescription(stereoGlobalTapButExcludeProcesses:)`) for system audio, TCC `kTCCServiceAudioCapture`.
- **Names:** an Accessibility tree snapshot every 400 ms.
  - Zoom tiles are `AXTabGroup`s whose description contains "Active speaker".
  - Meet's speaking class is `v5h6Xc` (obfuscated, so fragile).
  - Teams marks speaking with `vdi-frame-occlusion`.
  - Chromium needs `AXManualAccessibility`.
- **Failures:** any failure falls back to no name, never a wrong one.
- **Shell:** Electron plus Swift and Rust helpers. Local whisper and Gemma (we keep ElevenLabs and Claude).
