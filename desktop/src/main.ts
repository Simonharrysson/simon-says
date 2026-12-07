import { app, BrowserWindow, desktopCapturer, ipcMain, Menu, nativeImage, screen, session, shell, Tray, type WebContents } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { codeFromDeepLink, deepLinkInArgv, PendingSignIn, redeemRequest, redeemSucceeded, signInPageUrl } from "./auth";
import { SCHEME, siteOrigin, testHarness } from "./config";
import { menuTemplate, trayTemplate } from "./menu";
import { browserHandoff, FOCUS_SEARCH_JS, isExternalSafe, isGoogleSignInStart, isHome, isOurs, mayCheck, mayGrant, newMeetingPath } from "./nav";
import { installNow, startUpdates } from "./updater";
import { DEFAULT_SIZE, MIN_SIZE, restorable, type WindowState } from "./window-state";

// Simon Says for Mac, phase 1 (docs/superpowers/plans/2026-12-06-desktop-app.md): a Dock app whose
// windows show the web app from our own origin, a menu-bar icon, and sign-in through the system
// browser (simonsays:// deep link). The renderer is sandboxed with context isolation and no Node;
// it may only show our origin, everything else opens in the default browser.

const ORIGIN = siteOrigin();
const pending = new PendingSignIn();
let tray: Tray | null = null;
let updateReady = false;
/** Deep links that arrived before the app was ready (macOS sends open-url early). */
const early: string[] = [];

// ---------------------------------------------------------------------------------------------
// The test harness (e2e/desktop, unpackaged builds only): its own data folder, so a test run never
// shares cookies, window state or the single-instance lock with the app someone has open, and no
// simonsays:// registration, so the installed app keeps its deep links.

const testRun = testHarness(app.isPackaged);
if (testRun) app.setPath("userData", testRun.userData);

// ---------------------------------------------------------------------------------------------
// Single instance and the simonsays:// protocol.

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  if (testRun) {
    // No protocol registration under the harness (see above).
  } else if (process.defaultApp && process.argv.length >= 2) {
    // `electron .` in development: register with the path to this app.
    app.setAsDefaultProtocolClient(SCHEME, process.execPath, [path.resolve(process.argv[1])]);
  } else {
    app.setAsDefaultProtocolClient(SCHEME);
  }

  app.on("open-url", (event, url) => {
    event.preventDefault();
    if (app.isReady()) handleDeepLink(url);
    else early.push(url);
  });

  app.on("second-instance", (_event, argv) => {
    const link = deepLinkInArgv(argv);
    if (link) handleDeepLink(link);
    else showMain();
  });

  app.whenReady().then(ready);
}

// ---------------------------------------------------------------------------------------------
// Windows.

const statePath = () => path.join(app.getPath("userData"), "window-state.json");

function loadState(): WindowState | null {
  try {
    return restorable(JSON.parse(readFileSync(statePath(), "utf8")), screen.getAllDisplays().map((d) => d.workArea));
  } catch {
    return null;
  }
}

function saveState(win: BrowserWindow): void {
  try {
    const state: WindowState = { bounds: win.getNormalBounds(), maximized: win.isMaximized() };
    writeFileSync(statePath(), JSON.stringify(state));
  } catch {
    // Best effort.
  }
}

function createWindow(pathname = "/hem", remember = true): BrowserWindow {
  const saved = remember ? loadState() : null;
  const win = new BrowserWindow({
    ...(saved?.bounds ?? DEFAULT_SIZE),
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    title: "Simon Says",
    show: false,
    backgroundColor: "#ffffff",
    titleBarStyle: "default",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: true,
    },
  });
  if (saved?.maximized) win.maximize();
  win.once("ready-to-show", () => win.show());
  if (remember) {
    let timer: NodeJS.Timeout | undefined;
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(() => !win.isDestroyed() && saveState(win), 400);
    };
    win.on("resize", later);
    win.on("move", later);
    win.on("close", () => saveState(win));
  }
  void win.loadURL(`${ORIGIN}${pathname}`);
  return win;
}

function mainWindow(): BrowserWindow | null {
  return BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null;
}

function showMain(): BrowserWindow {
  const win = mainWindow() ?? createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return win;
}

function go(pathname: string): void {
  void showMain().loadURL(`${ORIGIN}${pathname}`);
}

function newMeeting(): void {
  const win = mainWindow();
  go(newMeetingPath(win ? win.webContents.getURL() : null, ORIGIN));
}

function search(): void {
  const win = showMain();
  const focus = () => void win.webContents.executeJavaScript(FOCUS_SEARCH_JS).catch(() => undefined);
  if (isHome(win.webContents.getURL(), ORIGIN) && !win.webContents.isLoading()) return focus();
  win.webContents.once("did-finish-load", focus);
  void win.loadURL(`${ORIGIN}/hem`);
}

// ---------------------------------------------------------------------------------------------
// Sign-in through the system browser.

function startSignIn(): void {
  const { challenge } = pending.start();
  void shell.openExternal(signInPageUrl(ORIGIN, challenge));
}

function handleDeepLink(link: string): void {
  const code = codeFromDeepLink(link);
  const win = showMain();
  if (!code) return;
  const verifier = pending.forCode();
  if (!verifier) {
    // No sign-in waiting here (app restarted, or a link from somewhere else): start over.
    void win.loadURL(`${ORIGIN}/login?fel=app`);
    return;
  }
  // A stray or failed code keeps the verifier (until 120 s after the first code); success spends it.
  const req = redeemRequest(ORIGIN, code, verifier);
  win.loadURL(req.url, { postData: [{ type: "rawData", bytes: Buffer.from(req.body) }], extraHeaders: req.extraHeaders }).then(
    () => {
      if (redeemSucceeded(win.webContents.getURL(), ORIGIN)) pending.done();
    },
    () => undefined,
  );
}

// ---------------------------------------------------------------------------------------------
// Hardening: every web contents may show our origin only.

function guard(contents: WebContents): void {
  const offOrigin = (event: { preventDefault(): void }, url: string) => {
    // Google's Drive/calendar consent can't finish in the app: that page opens in the browser.
    const handoff = browserHandoff(url, ORIGIN);
    if (handoff) {
      event.preventDefault();
      void shell.openExternal(handoff);
      return;
    }
    if (isOurs(url, ORIGIN)) return;
    event.preventDefault();
    if (isGoogleSignInStart(url)) {
      startSignIn();
      // The page's "Skickar dig till Google…" would spin forever: show it fresh.
      setTimeout(() => !contents.isDestroyed() && contents.reload(), 300);
    } else if (isExternalSafe(url)) void shell.openExternal(url);
  };
  contents.on("will-navigate", (event, url) => offOrigin(event, url));
  contents.on("will-redirect", (event, url) => offOrigin(event, url));
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    const handoff = browserHandoff(url, ORIGIN);
    if (handoff) void shell.openExternal(handoff);
    else if (isOurs(url, ORIGIN)) {
      const u = new URL(url);
      createWindow(`${u.pathname}${u.search}${u.hash}`, false);
    } else if (isGoogleSignInStart(url)) startSignIn();
    else if (isExternalSafe(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
}

function permissions(): void {
  const ses = session.defaultSession;
  // The microphone (audio only, never the camera) and a few harmless ones, for our origin only.
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    const mediaTypes = "mediaTypes" in details ? details.mediaTypes : undefined;
    callback(mayGrant(permission, ORIGIN, details.requestingUrl || contents.getURL(), mediaTypes));
  });
  ses.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => mayCheck(permission, ORIGIN, requestingOrigin, details.mediaType));
  // getDisplayMedia (the web recorder shares the call's sound until phase 2's native capture), our
  // origin only. macOS 15+: the system picker, where the person chooses (this handler then never
  // runs). Older macOS: the main screen (system sound is only capturable on Windows there).
  ses.setDisplayMediaRequestHandler(
    (request, callback) => {
      if (!isOurs(request.securityOrigin, ORIGIN)) return callback(null);
      desktopCapturer
        .getSources({ types: ["screen"] })
        .then((sources) => {
          if (!sources[0]) return callback(null);
          callback(process.platform === "win32" && request.audioRequested ? { video: sources[0], audio: "loopback" } : { video: sources[0] });
        })
        .catch(() => callback(null));
    },
    { useSystemPicker: true },
  );
}

// ---------------------------------------------------------------------------------------------

function buildTray(): void {
  const icon = nativeImage.createFromPath(path.join(__dirname, "..", "resources", "trayTemplate.png"));
  icon.setTemplateImage(true);
  tray ??= new Tray(icon);
  tray.setToolTip("Simon Says");
  tray.setContextMenu(
    Menu.buildFromTemplate(
      trayTemplate({
        open: () => showMain(),
        record: () => newMeeting(),
        quit: () => app.quit(),
        update: updateReady ? () => installNow() : undefined,
      }),
    ),
  );
}

function ready(): void {
  // Packaged, the Dock shows the bundle's icon.icns; `electron .` would show Electron's own icon.
  if (!app.isPackaged) app.dock?.setIcon(path.join(__dirname, "..", "resources", "icon.png"));
  ipcMain.on("simon-says:version", (event) => {
    event.returnValue = app.getVersion();
  });
  app.on("web-contents-created", (_event, contents) => guard(contents));
  permissions();

  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      menuTemplate(
        app.name,
        {
          newMeeting,
          newWindow: () => createWindow("/hem", false),
          search,
          signIn: startSignIn,
          back: () => mainWindow()?.webContents.navigationHistory.goBack(),
          forward: () => mainWindow()?.webContents.navigationHistory.goForward(),
          reload: () => mainWindow()?.webContents.reload(),
          home: () => go("/hem"),
        },
        !app.isPackaged,
      ),
    ),
  );
  buildTray();

  // Swipe back/forward and the mouse's side buttons.
  app.on("browser-window-created", (_e, win) => {
    win.on("swipe", (_ev, dir) => {
      if (dir === "right") win.webContents.navigationHistory.goBack();
      if (dir === "left") win.webContents.navigationHistory.goForward();
    });
    win.on("app-command", (_ev, cmd) => {
      if (cmd === "browser-backward") win.webContents.navigationHistory.goBack();
      if (cmd === "browser-forward") win.webContents.navigationHistory.goForward();
    });
  });

  createWindow();
  for (const link of early.splice(0)) handleDeepLink(link);
  const argvLink = deepLinkInArgv(process.argv);
  if (argvLink) handleDeepLink(argvLink);

  startUpdates(() => {
    updateReady = true;
    buildTray();
  });
}

app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
  else showMain();
});

// A Mac app stays running with no window (Dock and menu-bar icon); quitting is ⌘Q or "Avsluta".
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
