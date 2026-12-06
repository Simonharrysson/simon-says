import { app, Notification } from "electron";
import { autoUpdater } from "electron-updater";
import { UPDATE_FEED_URL } from "./config";

// Updates from our own storage (the public Vercel Blob store, UPDATE_FEED_URL), via
// electron-updater's generic provider. Checks at launch and every 6 h, downloads in the
// background, installs on quit. One quiet notice when a version is ready. Off in development.

export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000;

export function startUpdates(onReady: () => void): void {
  if (!app.isPackaged) return;
  autoUpdater.setFeedURL({ provider: "generic", url: UPDATE_FEED_URL });
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = null;
  let told = false;
  autoUpdater.on("update-downloaded", () => {
    onReady();
    if (told || !Notification.isSupported()) return;
    told = true;
    new Notification({ title: "Simon Says", body: "En ny version är klar. Den installeras när du avslutar.", silent: true }).show();
  });
  autoUpdater.on("error", (err) => console.warn(`update: ${err?.message ?? err}`.slice(0, 200)));
  const check = () => void autoUpdater.checkForUpdates().catch(() => undefined);
  check();
  setInterval(check, CHECK_EVERY_MS).unref();
}

export function installNow(): void {
  autoUpdater.quitAndInstall();
}
