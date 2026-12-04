import { describe, expect, it } from "vitest";
import { addressedNames, findAddressed, findIntroductions, type CueSegment } from "./cues";

const seg = (speaker: string, text: string, start_ms = 0, end_ms?: number, el_session_id = "s1"): CueSegment => ({
  el_session_id,
  speaker,
  text,
  start_ms,
  end_ms: end_ms ?? start_ms + 2000,
});

describe("findIntroductions", () => {
  it("finds clear self-introductions (a greeting, then the name) in Swedish and English, anywhere in the meeting", () => {
    const out = findIntroductions([
      seg("speaker_0", "Hej, jag heter Miguel."),
      seg("speaker_1", "Hej, det är Anna här, jag ringer från bilen.", 30 * 60_000),
      seg("speaker_2", "Hi everyone, I'm Daniel Holm.", 45 * 60_000),
      seg("speaker_3", "Okej. Hallå, mitt namn är Leila och jag är ny.", 50 * 60_000),
    ]);
    expect(out.filter((i) => i.sure).map((i) => [i.speakerLabel, i.name])).toEqual([
      ["speaker_0", "Miguel"],
      ["speaker_1", "Anna"],
      ["speaker_2", "Daniel Holm"],
      ["speaker_3", "Leila"],
    ]);
  });
  it("without a greeting it is only a hint: 'Jag heter X', 'Det är X här', 'My name is X' (quoted, read aloud, a role)", () => {
    const out = findIntroductions([
      seg("speaker_0", "Jag heter Miguel."),
      seg("speaker_1", "Det är Anna här."),
      seg("speaker_2", "My name is Daniel."),
    ]);
    expect(out.map((i) => [i.speakerLabel, i.name, i.sure])).toEqual([
      ["speaker_0", "Miguel", false],
      ["speaker_1", "Anna", false],
      ["speaker_2", "Daniel", false],
    ]);
  });
  it("never takes a name said about someone else, or a lowercase word", () => {
    const out = findIntroductions([
      seg("speaker_0", "Han sa att jag heter Kalle i filmen."),
      seg("speaker_1", "jag heter inte så."),
      seg("speaker_2", "I'm going to share my screen."),
      seg("speaker_3", "Hi, I'm Sorry for being late."),
    ]);
    expect(out.filter((i) => i.sure)).toEqual([]);
  });
  it("unclear ones are hints for the name round only", () => {
    const out = findIntroductions([seg("speaker_0", "Det är Anna."), seg("speaker_1", "I'm Omar, from the board."), seg("speaker_2", "Per här.")]);
    expect(out.map((i) => [i.speakerLabel, i.name, i.sure])).toEqual([
      ["speaker_0", "Anna", false],
      ["speaker_1", "Omar", false],
      ["speaker_2", "Per", false],
    ]);
  });
  it("is not sure when a label gives two names, or two labels give one name", () => {
    const out = findIntroductions([
      seg("speaker_0", "Hej, jag heter Anna."),
      seg("speaker_0", "Hej, jag heter Bo.", 1000),
      seg("speaker_1", "Hej, jag heter Cilla."),
      seg("speaker_2", "Hej, jag heter Cilla.", 2000),
      seg("speaker_3", "Hej, jag heter Dana."),
    ]);
    expect(out.filter((i) => i.sure).map((i) => i.name)).toEqual(["Dana"]);
  });
  it("reads resolved labels (merges) and skips undiarized runs", () => {
    const out = findIntroductions([seg("speaker_4", "Hej, jag heter Eva."), seg("unknown", "Hej, jag heter Fia.")], (_s, raw) => (raw === "speaker_4" ? "speaker_0" : raw));
    expect(out).toEqual([expect.objectContaining({ elSessionId: "s1", speakerLabel: "speaker_0", name: "Eva", atMs: 0, sure: true })]);
    expect(out).toHaveLength(1);
  });
});

describe("addressedNames", () => {
  it("a name that starts or ends the sentence; not one in the middle", () => {
    expect(addressedNames("Magnus, you take the lead.")).toEqual(["Magnus"]);
    expect(addressedNames("Vad tycker du, Karin?")).toEqual(["Karin"]);
    expect(addressedNames("Jag pratade med Karin igår.")).toEqual([]);
    expect(addressedNames("Okej. Leila: du kollade budgeten?")).toEqual(["Leila"]);
  });
});

describe("findAddressed", () => {
  const people = ["Magnus Ek", "Karin Berg", "Bo Lund"];
  it("'Magnus, you take the lead' + a reply from another label within 5 s → that label is Magnus?", () => {
    const out = findAddressed([seg("speaker_0", "Magnus, you take the lead.", 0, 2000), seg("speaker_1", "Sure, thanks.", 3000)], people);
    expect(out).toEqual([{ elSessionId: "s1", speakerLabel: "speaker_1", name: "Magnus Ek" }]);
  });
  it("no suggestion: a late reply, a name outside the candidates, a mid-sentence name", () => {
    expect(findAddressed([seg("speaker_0", "Magnus, you take the lead.", 0, 2000), seg("speaker_1", "Sure.", 8000)], people)).toEqual([]);
    expect(findAddressed([seg("speaker_0", "Zlatan, you take the lead.", 0, 2000), seg("speaker_1", "Sure.", 3000)], people)).toEqual([]);
    expect(findAddressed([seg("speaker_0", "I talked to Magnus about it.", 0, 2000), seg("speaker_1", "Sure.", 3000)], people)).toEqual([]);
    expect(findAddressed([seg("speaker_0", "Magnus, you start.", 0, 2000), seg("speaker_1", "Ok.", 3000)], [])).toEqual([]);
  });
  it("no suggestion when the label gets two different names, already has one, or the name is taken", () => {
    const twice = [
      seg("speaker_0", "Magnus, you start.", 0, 2000),
      seg("speaker_1", "Ok.", 3000, 4000),
      seg("speaker_0", "Karin, your turn.", 10_000, 12_000),
      seg("speaker_1", "Yes.", 13_000),
    ];
    expect(findAddressed(twice, people)).toEqual([]);
    const pair = [seg("speaker_0", "Magnus, you start.", 0, 2000), seg("speaker_1", "Ok.", 3000)];
    expect(findAddressed(pair, people, { named: new Map([["s1::speaker_1", "Bo Lund"]]) })).toEqual([]);
    expect(findAddressed(pair, people, { named: new Map([["s1::speaker_2", "Magnus Ek"]]) })).toEqual([]);
    expect(findAddressed(pair, people, { open: () => false })).toEqual([]);
  });
  it("a first name two candidates share is never a suggestion", () => {
    const pair = [seg("speaker_0", "Karin, du först.", 0, 2000), seg("speaker_1", "Ja.", 3000)];
    expect(findAddressed(pair, ["Karin Berg", "Karin Ek"])).toEqual([]);
  });
});

describe("addressing vs introducing", () => {
  it("'Jonas Holm, kassör' introduces, it does not address; a plain 'Självklart, Daniel.' is not clear-cut", () => {
    expect(addressedNames("Jonas Holm, kassör.")).toEqual([]);
    expect(addressedNames("Självklart, Daniel.")).toEqual([]);
    expect(addressedNames("Leila, du kollade budgeten?")).toEqual(["Leila"]);
  });
  it("a line where the speaker introduces themselves addresses nobody", () => {
    const pair = [seg("speaker_0", "Hej, jag heter Bo Lund, du kan ringa mig."), seg("speaker_1", "Ok.", 2500)];
    expect(findAddressed(pair, ["Bo Lund"])).toEqual([]);
  });
});

describe("the name Simon", () => {
  it("is a name; only the app's 'Simon Says' is not", () => {
    expect(findIntroductions([seg("speaker_0", "Hej, jag heter Simon.")]).map((i) => i.name)).toEqual(["Simon"]);
    expect(addressedNames("Simon, du tar det?")).toEqual(["Simon"]);
    expect(findIntroductions([seg("speaker_0", "Hej, jag heter Simon Says.")])).toEqual([]);
  });
});
