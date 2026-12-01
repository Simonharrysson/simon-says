import { describe, expect, it } from "vitest";
import { isMeetingLanguage, sttLanguage } from "./language";

describe("sttLanguage (Mötesspråk)", () => {
  it("uses the förening's explicit choice when it has one", () => {
    expect(sttLanguage({ kind: "forening", meeting_language: "sv" }, "en")).toBe("sv");
    expect(sttLanguage({ kind: "forening", meeting_language: "en" }, "sv")).toBe("en");
    expect(sttLanguage({ kind: "foretag", meeting_language: "auto" }, "sv")).toBe("auto");
  });

  it("never set (or unreadable): auto, whatever the starter's language (a lock ruins a meeting that switches)", () => {
    expect(sttLanguage({ kind: "forening", meeting_language: null }, "sv")).toBe("auto");
    expect(sttLanguage({ kind: "forening", meeting_language: null }, "en")).toBe("auto");
    expect(sttLanguage({ kind: "forening" }, null)).toBe("auto");
    expect(sttLanguage({ kind: "forening", meeting_language: "no" }, null)).toBe("auto");
    expect(sttLanguage(null, "en")).toBe("auto");
  });

  it("Privat is always auto", () => {
    expect(sttLanguage({ kind: "privat", meeting_language: "sv" }, "en")).toBe("auto");
    expect(sttLanguage({ kind: "privat", meeting_language: null }, "sv")).toBe("auto");
  });

  it("isMeetingLanguage", () => {
    expect(isMeetingLanguage("auto")).toBe(true);
    expect(isMeetingLanguage("nb")).toBe(false);
    expect(isMeetingLanguage(null)).toBe(false);
  });
});
