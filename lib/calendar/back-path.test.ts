import { describe, expect, it } from "vitest";
import { calendarBackPath } from "./back-path";

const ID = "3f1c2b4a-1d2e-4f5a-8b9c-0d1e2f3a4b5c";

describe("calendarBackPath", () => {
  it("returns to Inställningar, an org page, its settings or its Kom igång guide", () => {
    expect(calendarBackPath("/installningar")).toBe("/installningar");
    expect(calendarBackPath(`/orgs/${ID}`)).toBe(`/orgs/${ID}`);
    expect(calendarBackPath(`/orgs/${ID}/installningar`)).toBe(`/orgs/${ID}/installningar`);
    expect(calendarBackPath(`/orgs/${ID}/kom-igang`)).toBe(`/orgs/${ID}/kom-igang`);
  });

  it("anything else goes to Inställningar (no query, no other path, no other host)", () => {
    for (const v of [`/orgs/${ID}/kom-igang?steg=3`, `/orgs/${ID}/protokoll`, "//evil.example", "https://evil.example", `/orgs/not-a-uuid/kom-igang`, null, 7]) {
      expect(calendarBackPath(v)).toBe("/installningar");
    }
  });
});
