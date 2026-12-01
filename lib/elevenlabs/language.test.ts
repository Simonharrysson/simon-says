import { describe, expect, it } from "vitest";
import { isMeetingLanguage, sttLanguage } from "./language";

describe("sttLanguage (Mötesspråk)", () => {
  it("uses the förening's setting when it has one", () => {
    expect(sttLanguage({ kind: "forening", meeting_language: "sv" }, "en")).toBe("sv");
    expect(sttLanguage({ kind: "forening", meeting_language: "en" }, "sv")).toBe("en");
    expect(sttLanguage({ kind: "foretag", meeting_language: "auto" }, "sv")).toBe("auto");
  });

  it("never set (or unreadable): the starter's language, Swedish when unknown", () => {
    expect(sttLanguage({ kind: "forening", meeting_language: null }, "sv")).toBe("sv");
    expect(sttLanguage({ kind: "forening", meeting_language: null }, "en")).toBe("en");
    expect(sttLanguage({ kind: "forening" }, null)).toBe("sv");
    expect(sttLanguage({ kind: "forening", meeting_language: "no" }, null)).toBe("sv");
    expect(sttLanguage(null, "en")).toBe("en");
  });

  it("Privat always follows its owner's language", () => {
    expect(sttLanguage({ kind: "privat", meeting_language: "auto" }, "en")).toBe("en");
    expect(sttLanguage({ kind: "privat", meeting_language: null }, "sv")).toBe("sv");
  });

  it("isMeetingLanguage", () => {
    expect(isMeetingLanguage("auto")).toBe(true);
    expect(isMeetingLanguage("nb")).toBe(false);
    expect(isMeetingLanguage(null)).toBe(false);
  });
});
