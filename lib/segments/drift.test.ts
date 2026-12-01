import { describe, expect, it } from "vitest";
import { acceptFix, dominantLanguage, driftReason, normLang, wordsInWindow } from "./drift";

describe("normLang", () => {
  it("maps ISO 639-3 and regional codes to 639-1", () => {
    expect(normLang("swe")).toBe("sv");
    expect(normLang("ENG")).toBe("en");
    expect(normLang("en-US")).toBe("en");
    expect(normLang("nob")).toBe("no");
    expect(normLang("")).toBeNull();
    expect(normLang(null)).toBeNull();
  });
});

describe("driftReason", () => {
  it("Swedish and English lines are fine, mixed mid-sentence too", () => {
    expect(driftReason("Då bestämmer vi att hackathonet blir i februari.", "sv")).toBeNull();
    expect(driftReason("I think we should book the venue this week.", "eng")).toBeNull();
    expect(driftReason("Vi kör, let's go then.", "sv")).toBeNull();
  });

  it("foreign scripts drift whatever language was reported", () => {
    expect(driftReason("हम बजट पर बात करेंगे", "sv")).toBe("script");
    expect(driftReason("我们讨论预算", null)).toBe("script");
    expect(driftReason("Мы обсудим бюджет", "en")).toBe("script");
    expect(driftReason("نتحدث عن الميزانية", undefined)).toBe("script");
  });

  it("a stray foreign letter in a Swedish line does not count", () => {
    expect(driftReason("Vi pratade med Ωmega-gruppen om budgeten i går kväll.", "sv")).toBeNull();
  });

  it("Swedish heard as Norwegian drifts, on a long enough line", () => {
    expect(driftReason("Vi skal snakke om budsjettet nå", "nor")).toBe("lang");
    expect(driftReason("Ja takk", "no")).toBeNull();
  });

  it("an org's own extra language is allowed", () => {
    expect(driftReason("Wir sprechen über das Budget heute", "deu")).toBe("lang");
    expect(driftReason("Wir sprechen über das Budget heute", "deu", ["sv", "en", "de"])).toBeNull();
  });

  it("no letters, no drift", () => {
    expect(driftReason("…", "hi")).toBeNull();
    expect(driftReason("123 456", "zh")).toBeNull();
  });
});

describe("dominantLanguage", () => {
  it("the most spoken allowed language, weighted by length", () => {
    const recent = [
      { text: "Ja.", lang: "en" },
      { text: "Okej.", lang: "en" },
      { text: "Vi har åtta tusen kronor kvar till hackathonet i februari.", lang: "swe" },
    ];
    expect(dominantLanguage(recent, "en")).toBe("sv");
  });

  it("drifted lines and unknown languages don't vote", () => {
    const recent = [
      { text: "Vi skal snakke om budsjettet nå og i morgen også", lang: "nor" },
      { text: "हम बजट पर बात करेंगे और बहुत कुछ", lang: "hi" },
      { text: "Let's post it in the Discord.", lang: "en" },
    ];
    expect(dominantLanguage(recent, "sv")).toBe("en");
  });

  it("no history: the fallback", () => {
    expect(dominantLanguage([], "en")).toBe("en");
    expect(dominantLanguage([], "auto")).toBe("auto");
  });

  it("only the last N lines count", () => {
    const old = Array.from({ length: 10 }, () => ({ text: "This is a long English line about the venue.", lang: "en" }));
    const now = Array.from({ length: 3 }, () => ({ text: "Det här är en lång svensk rad om lokalen.", lang: "sv" }));
    expect(dominantLanguage([...old, ...now], "en", undefined, 3)).toBe("sv");
  });
});

describe("wordsInWindow", () => {
  const words = [
    { text: "Hej", start: 0.0, end: 0.4, type: "word" },
    { text: " ", start: 0.4, end: 0.5, type: "spacing" },
    { text: "vi", start: 10.0, end: 10.2, type: "word" },
    { text: " ", start: 10.2, end: 10.3, type: "spacing" },
    { text: "pratar", start: 10.3, end: 10.8, type: "word" },
    { text: "budget.", start: 11.0, end: 11.5, type: "word" },
    { text: "(skratt)", start: 11.6, end: 12.0, type: "audio_event" },
    { text: "Nästa", start: 20.0, end: 20.5, type: "word" },
  ];
  const chunkStart = 1_000_000;

  it("keeps the words whose middle falls in the line's window", () => {
    expect(wordsInWindow(words, chunkStart, chunkStart + 10_000, chunkStart + 11_500).join(" ")).toBe("vi pratar budget.");
  });

  it("slack covers a small clock difference", () => {
    expect(wordsInWindow(words, chunkStart, chunkStart + 10_400, chunkStart + 11_000, 600)).toEqual(["vi", "pratar", "budget."]);
    expect(wordsInWindow(words, chunkStart, chunkStart + 10_400, chunkStart + 11_000, 0)).toEqual(["pratar"]);
  });

  it("nothing in the window: nothing", () => {
    expect(wordsInWindow(words, chunkStart, chunkStart + 30_000, chunkStart + 31_000)).toEqual([]);
  });
});

describe("acceptFix", () => {
  it("takes a better line", () => {
    expect(acceptFix("हम बजट पर बात करेंगे", "Vi  pratar om budgeten ", "sv")).toBe("Vi pratar om budgeten");
  });
  it("keeps the original when nothing better was heard", () => {
    expect(acceptFix("हम बजट", "", "sv")).toBeNull();
    expect(acceptFix("Vi pratar", "Vi pratar", "sv")).toBeNull();
    expect(acceptFix("हम बजट", "हम बजट पर बात", "sv")).toBeNull();
  });
});
