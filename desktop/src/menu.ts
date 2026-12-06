import type { MenuItemConstructorOptions } from "electron";

// The macOS menu bar, in Swedish. Standard roles do the work (Redigera, Fönster); the app's own
// commands come in as callbacks so the template is tested without Electron (test/menu.test.ts).

export interface MenuActions {
  newMeeting(): void;
  newWindow(): void;
  search(): void;
  signIn(): void;
  back(): void;
  forward(): void;
  reload(): void;
  home(): void;
}

export function menuTemplate(appName: string, a: MenuActions, dev = false): MenuItemConstructorOptions[] {
  return [
    {
      label: appName,
      submenu: [
        { role: "about", label: `Om ${appName}` },
        { type: "separator" },
        { role: "services", label: "Tjänster" },
        { type: "separator" },
        { role: "hide", label: `Göm ${appName}` },
        { role: "hideOthers", label: "Göm övriga" },
        { role: "unhide", label: "Visa alla" },
        { type: "separator" },
        { role: "quit", label: `Avsluta ${appName}` },
      ],
    },
    {
      label: "Arkiv",
      submenu: [
        { label: "Nytt möte", accelerator: "CmdOrCtrl+N", click: () => a.newMeeting() },
        { label: "Nytt fönster", accelerator: "Shift+CmdOrCtrl+N", click: () => a.newWindow() },
        { label: "Sök", accelerator: "CmdOrCtrl+K", click: () => a.search() },
        { type: "separator" },
        { label: "Logga in i webbläsaren…", click: () => a.signIn() },
        { type: "separator" },
        { role: "close", label: "Stäng fönster" },
      ],
    },
    {
      label: "Redigera",
      submenu: [
        { role: "undo", label: "Ångra" },
        { role: "redo", label: "Gör om" },
        { type: "separator" },
        { role: "cut", label: "Klipp ut" },
        { role: "copy", label: "Kopiera" },
        { role: "paste", label: "Klistra in" },
        { role: "pasteAndMatchStyle", label: "Klistra in och matcha stil" },
        { role: "delete", label: "Radera" },
        { role: "selectAll", label: "Markera allt" },
      ],
    },
    {
      label: "Visa",
      submenu: [
        { label: "Hem", accelerator: "Shift+CmdOrCtrl+H", click: () => a.home() },
        { label: "Bakåt", accelerator: "CmdOrCtrl+[", click: () => a.back() },
        { label: "Framåt", accelerator: "CmdOrCtrl+]", click: () => a.forward() },
        { label: "Läs in igen", accelerator: "CmdOrCtrl+R", click: () => a.reload() },
        { type: "separator" },
        { role: "resetZoom", label: "Verklig storlek" },
        { role: "zoomIn", label: "Zooma in" },
        { role: "zoomOut", label: "Zooma ut" },
        { type: "separator" },
        { role: "togglefullscreen", label: "Helskärm" },
        ...(dev ? ([{ type: "separator" }, { role: "toggleDevTools", label: "Utvecklarverktyg" }] as MenuItemConstructorOptions[]) : []),
      ],
    },
    {
      label: "Fönster",
      role: "windowMenu",
      submenu: [
        { role: "minimize", label: "Minimera" },
        { role: "zoom", label: "Zooma" },
        { type: "separator" },
        { role: "front", label: "Lägg alla överst" },
      ],
    },
  ];
}

/** The menu-bar (Tray) menu. */
export function trayTemplate(a: { open(): void; record(): void; quit(): void; update?: () => void }): MenuItemConstructorOptions[] {
  return [
    { label: "Öppna Simon Says", click: () => a.open() },
    { label: "Starta inspelning", click: () => a.record() },
    ...(a.update ? ([{ type: "separator" }, { label: "Starta om och uppdatera", click: () => a.update!() }] as MenuItemConstructorOptions[]) : []),
    { type: "separator" },
    { label: "Avsluta", click: () => a.quit() },
  ];
}
