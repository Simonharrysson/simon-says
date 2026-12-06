import { describe, expect, it } from "vitest";
import { MIN_SIZE, restorable } from "../src/window-state";

const screen = [{ x: 0, y: 0, width: 1440, height: 900 }];

describe("window position", () => {
  it("restores a saved position on a display that is still there", () => {
    expect(restorable({ bounds: { x: 100, y: 80, width: 1200, height: 800 }, maximized: true }, screen)).toEqual({ bounds: { x: 100, y: 80, width: 1200, height: 800 }, maximized: true });
  });

  it("ignores a position on a display that is gone, and junk", () => {
    expect(restorable({ bounds: { x: 3000, y: 80, width: 1200, height: 800 } }, screen)).toBeNull();
    expect(restorable({ bounds: { x: "1" } }, screen)).toBeNull();
    expect(restorable(null, screen)).toBeNull();
  });

  it("never smaller than the minimum", () => {
    expect(restorable({ bounds: { x: 0, y: 0, width: 10, height: 10 } }, screen)?.bounds).toMatchObject({ width: MIN_SIZE.width, height: MIN_SIZE.height });
  });
});
