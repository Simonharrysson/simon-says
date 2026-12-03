import { describe, expect, it } from "vitest";
import { formatDay } from "./format";

describe("dashboard format", () => {
  const now = new Date("2026-11-26T12:00:00Z");
  it("formatDay: year only when not this year", () => {
    expect(formatDay("2026-11-24T17:00:00Z", now)).toBe("24 nov");
    expect(formatDay("2025-09-02T17:00:00Z", now)).toBe("2 sep 2025");
  });
});
