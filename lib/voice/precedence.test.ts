import { describe, expect, it } from "vitest";
import { isGuess, pickName, type ChannelName, type LabelName } from "./precedence";

// Smart names: the full order. human > voice ≥ 85 > side (mic) > self-introduction > voice ≥ 70 >
// name round > suggestions (addressed, the tab's one guest, a voice 50–69) > label. Fictional people.
const ADA = { name: "Ada Andersson", personId: "p-ada" };
const BO = { name: "Bo Berg", personId: "p-bo" };
const MIGUEL = { name: "Miguel Ruiz", personId: "p-miguel" };
const MAGNUS = { name: "Magnus Ek", personId: "p-magnus" };

const mic: ChannelName = { channel: "mic", who: ADA, certain: true, not: null };
const tabBo: ChannelName = { channel: "tab", who: BO, certain: false, not: ADA };
const voice = (who: { name: string; personId: string }, confidence: number) => ({ ...who, level: "match" as const, confidence });
const suggestVoice = { ...BO, level: "suggest" as const };

const intro: LabelName = { name: MIGUEL.name, namedBy: "intro", personId: MIGUEL.personId };
const addressed: LabelName = { name: null, namedBy: null, suggestion: MAGNUS };

describe("pickName: self-introductions and being addressed", () => {
  it("a person's naming beats a self-introduction", () => {
    expect(pickName({ name: "Bo Berg", namedBy: "human" }, null)).toMatchObject({ source: "human" });
  });
  it("a self-introduction is certain, never a person's word: a line's voice ≥ 85 and the mic side beat it", () => {
    expect(pickName(intro, null)).toEqual({ name: MIGUEL.name, source: "intro", needsConfirm: false, personId: MIGUEL.personId });
    expect(isGuess(pickName(intro, null))).toBe(false);
    expect(pickName(intro, voice(BO, 90))).toMatchObject({ name: BO.name, source: "voice" });
    expect(pickName(intro, null, mic)).toMatchObject({ name: ADA.name, source: "channel" });
  });
  it("a self-introduction beats a voice 70–84 and the name round", () => {
    expect(pickName(intro, voice(BO, 75))).toMatchObject({ name: MIGUEL.name, source: "intro" });
    expect(pickName(intro, null, tabBo)).toMatchObject({ name: MIGUEL.name, source: "intro" });
  });
  it("a self-introduction never names someone the side rules out (the tab is never the recorder)", () => {
    expect(pickName({ name: ADA.name, namedBy: "intro", personId: ADA.personId }, null, tabBo)).toMatchObject({ name: BO.name, needsConfirm: true });
  });
  it("being addressed is a suggestion: below a voice and the round, above the tab's guest and a voice 50–69", () => {
    expect(pickName(addressed, null)).toEqual({ name: MAGNUS.name, source: "addressed", needsConfirm: true, personId: MAGNUS.personId });
    expect(isGuess(pickName(addressed, null))).toBe(true);
    expect(pickName(addressed, voice(BO, 72))).toMatchObject({ name: BO.name, source: "voice" });
    expect(pickName({ ...addressed, name: "Cilla", namedBy: "round" }, null)).toMatchObject({ name: "Cilla", source: "round" });
    expect(pickName(addressed, null, tabBo)).toMatchObject({ name: MAGNUS.name, source: "addressed" });
    expect(pickName(addressed, suggestVoice)).toMatchObject({ name: MAGNUS.name, source: "addressed" });
    expect(pickName(addressed, null, mic)).toMatchObject({ name: ADA.name, source: "channel", needsConfirm: false });
  });
  it("a suggestion is dropped on a split label or when it names the recorder on the tab side", () => {
    expect(pickName({ ...addressed, split: true }, null)).toMatchObject({ name: null, source: "label" });
    expect(pickName({ name: null, suggestion: ADA }, null, tabBo)).toMatchObject({ name: BO.name, source: "channel", needsConfirm: true });
  });
  it("an enrolled person's own voice ≥ 85 on a line always beats an intro naming someone else (no spoofing)", () => {
    expect(pickName({ ...intro, enrolled: true }, voice(BO, 90))).toMatchObject({ name: BO.name, source: "voice" });
    expect(pickName({ ...intro, enrolled: true }, voice(BO, 85))).toMatchObject({ name: BO.name, source: "voice" });
    // A person's own naming keeps its enrolled exception.
    expect(pickName({ name: MIGUEL.name, namedBy: "human", personId: MIGUEL.personId, enrolled: true }, voice(BO, 90))).toMatchObject({ source: "human" });
  });
});
