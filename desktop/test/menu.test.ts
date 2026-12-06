import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it, vi } from "vitest";
import { menuTemplate, trayTemplate } from "../src/menu";

const find = (items: MenuItemConstructorOptions[], label: string): MenuItemConstructorOptions | undefined => {
  for (const i of items) {
    if (i.label === label) return i;
    const sub = Array.isArray(i.submenu) ? find(i.submenu, label) : undefined;
    if (sub) return sub;
  }
  return undefined;
};

describe("menus", () => {
  const actions = { newMeeting: vi.fn(), newWindow: vi.fn(), search: vi.fn(), signIn: vi.fn(), back: vi.fn(), forward: vi.fn(), reload: vi.fn(), home: vi.fn() };

  it("Swedish top-level menus with the standard roles", () => {
    const t = menuTemplate("Simon Says", actions);
    expect(t.map((m) => m.label)).toEqual(["Simon Says", "Arkiv", "Redigera", "Visa", "Fönster"]);
    expect(find(t, "Kopiera")?.role).toBe("copy");
    expect(find(t, "Fönster")?.role).toBe("windowMenu");
    expect(find(t, "Utvecklarverktyg")).toBeUndefined();
  });

  it("⌘N new meeting, ⌘K search, back and forward", () => {
    const t = menuTemplate("Simon Says", actions);
    const nytt = find(t, "Nytt möte")!;
    expect(nytt.accelerator).toBe("CmdOrCtrl+N");
    (nytt.click as () => void)();
    expect(actions.newMeeting).toHaveBeenCalled();
    const sok = find(t, "Sök")!;
    expect(sok.accelerator).toBe("CmdOrCtrl+K");
    (sok.click as () => void)();
    expect(actions.search).toHaveBeenCalled();
    expect(find(t, "Bakåt")?.accelerator).toBe("CmdOrCtrl+[");
    expect(find(t, "Framåt")?.accelerator).toBe("CmdOrCtrl+]");
  });

  it("the menu-bar icon: Öppna, Starta inspelning, Avsluta (and an update when one is ready)", () => {
    const open = vi.fn();
    const labels = (t: MenuItemConstructorOptions[]) => t.filter((i) => i.label).map((i) => i.label);
    expect(labels(trayTemplate({ open, record: vi.fn(), quit: vi.fn() }))).toEqual(["Öppna Simon Says", "Starta inspelning", "Avsluta"]);
    expect(labels(trayTemplate({ open, record: vi.fn(), quit: vi.fn(), update: vi.fn() }))).toEqual(["Öppna Simon Says", "Starta inspelning", "Starta om och uppdatera", "Avsluta"]);
  });
});
