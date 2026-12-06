// Local smoke check (not shipped): starts the app, waits for the first page, then writes a
// screenshot of the window and a short report (menus, URL, bridge, tray icon) and quits.
//   npx electron scripts/smoke.cjs [shot.png]
const { app, BrowserWindow, Menu, nativeImage } = require("electron");
const { writeFileSync } = require("node:fs");
const path = require("node:path");

const navigations = [];
app.on("web-contents-created", (_e, c) => {
  for (const ev of ["will-navigate", "will-redirect", "did-navigate"]) c.on(ev, (_x, url) => navigations.push(`${ev} ${url.split("?")[0]}`));
});

require("../out/main.js");

const shot = process.argv.find((a) => a.endsWith(".png")) || path.join(__dirname, "..", "smoke.png");

app.whenReady().then(() => {
  setTimeout(async () => {
    const win = BrowserWindow.getAllWindows()[0];
    const menu = Menu.getApplicationMenu();
    const report = {
      url: win?.webContents.getURL(),
      bounds: win?.getBounds(),
      menus: menu?.items.map((i) => ({ label: i.label, items: i.submenu?.items.filter((s) => s.label).map((s) => `${s.label}${s.accelerator ? ` (${s.accelerator})` : ""}`) })),
      bridge: await win?.webContents.executeJavaScript("JSON.stringify(window.simonSays ?? null) + ' node:' + (typeof require)").catch((e) => String(e)),
      prefs: win && { sandbox: win.webContents.getLastWebPreferences().sandbox, contextIsolation: win.webContents.getLastWebPreferences().contextIsolation, nodeIntegration: win.webContents.getLastWebPreferences().nodeIntegration },
      navigations,
      trayIcon: nativeImage.createFromPath(path.join(__dirname, "..", "resources", "trayTemplate.png")).getSize(),
    };
    if (win) writeFileSync(shot, (await win.webContents.capturePage()).toPNG());
    console.log(JSON.stringify(report, null, 2));
    app.exit(0);
  }, 12000);
});
