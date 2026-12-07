import { describe, expect, it } from "vitest";
import { recentFirst } from "./recent-orgs";

describe("recentFirst", () => {
  it("puts the most recently opened orgs first, then the rest in the switcher's order, capped", () => {
    expect(recentFirst(["a", "b", "c", "d", "e"], 4, ["d", "b"])).toEqual(["d", "b", "a", "c"]);
  });

  it("never returns an org that isn't in the user's own list (another account on this browser)", () => {
    expect(recentFirst(["a", "b"], 4, ["x", "b", "y"])).toEqual(["b", "a"]);
  });
});
