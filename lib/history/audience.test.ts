import { describe, expect, it } from "vitest";
import { defaultAudience, everyoneReads, parseAudience } from "./audience";

describe("import audience (0082)", () => {
  it("defaults to Bara jag with the tree on, else Alla i organisationen", () => {
    expect(defaultAudience(true)).toBe("me");
    expect(defaultAudience(false)).toBe("org");
  });

  it("accepts only the three picks", () => {
    expect(parseAudience("me")).toBe("me");
    expect(parseAudience("admins")).toBe("admins");
    expect(parseAudience("org")).toBe("org");
    for (const bad of ["world", "", null, undefined, 1, ["org"]]) expect(parseAudience(bad)).toBeNull();
  });

  it("what everyone receives: Alla always; rows from before 0082 only while the tree is off", () => {
    expect(everyoneReads("org", true)).toBe(true);
    expect(everyoneReads("org", false)).toBe(true);
    expect(everyoneReads("admins", false)).toBe(false);
    expect(everyoneReads("me", false)).toBe(false);
    expect(everyoneReads(null, false)).toBe(true);
    expect(everyoneReads(null, true)).toBe(false);
  });
});
