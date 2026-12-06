// Remembering where the main window was (userData/window-state.json). Pure parts are tested.

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowState {
  bounds: Bounds;
  maximized: boolean;
}

export const DEFAULT_SIZE = { width: 1280, height: 860 } as const;
export const MIN_SIZE = { width: 480, height: 400 } as const;

/** A saved state, if it is well-formed and still mostly on one of `workAreas` (a display may be gone). */
export function restorable(saved: unknown, workAreas: Bounds[]): WindowState | null {
  if (!saved || typeof saved !== "object") return null;
  const s = saved as { bounds?: Partial<Bounds>; maximized?: unknown };
  const b = s.bounds;
  if (!b || ![b.x, b.y, b.width, b.height].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  const bounds = { x: b.x!, y: b.y!, width: Math.max(MIN_SIZE.width, b.width!), height: Math.max(MIN_SIZE.height, b.height!) };
  const visible = workAreas.some((a) => {
    const w = Math.min(bounds.x + bounds.width, a.x + a.width) - Math.max(bounds.x, a.x);
    const h = Math.min(bounds.y + bounds.height, a.y + a.height) - Math.max(bounds.y, a.y);
    return w >= 100 && h >= 100;
  });
  return visible ? { bounds, maximized: s.maximized === true } : null;
}
