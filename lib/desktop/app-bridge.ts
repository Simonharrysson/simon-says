import { useSyncExternalStore } from "react";
import { safeNextPath } from "@/lib/next-path";

// The web page's side of the Mac app (desktop/, 0103). The app's preload sets
// `window.simonSays = { isApp: true, version }`. Google's consent pages can't run inside the app
// (Google refuses embedded web views, and the OAuth verifier cookie would sit in the app's cookie
// jar), so in the app, "Koppla kalender" and the Drive consent hand the same page over to the
// default browser instead: a link to HANDOFF_PATH, which the app opens in the browser.

/** The app opens `?till=<path>` of this route in the default browser (desktop/src/nav.ts). In a browser it simply goes there. */
export const HANDOFF_PATH = "/appen/webblasare";

/** The handoff link for a same-site path (anything else becomes "/"). */
export function browserHandoffHref(path: string): string {
  return `${HANDOFF_PATH}?till=${encodeURIComponent(safeNextPath(path))}`;
}

/** In the app: the Drive consent in the browser, back to `path` there when done (app/appen/drive). */
export function driveConsentHandoffHref(path: string): string {
  return browserHandoffHref(`/appen/drive?tillbaka=${encodeURIComponent(safeNextPath(path))}`);
}

type AppWindow = { simonSays?: { isApp?: unknown } };

/** Runs in the Mac app (never on the server). */
export function inDesktopApp(win: AppWindow | undefined = typeof window === "undefined" ? undefined : (window as unknown as AppWindow)): boolean {
  return win?.simonSays?.isApp === true;
}

const noop = () => () => {};

/** `inDesktopApp()` for a component: false on the server and in the first render, then the truth. */
export function useInDesktopApp(): boolean {
  return useSyncExternalStore(noop, () => inDesktopApp(), () => false);
}
