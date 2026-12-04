import { describe, expect, it } from "vitest";
import { channelName, labelChannels, type CallPeople } from "./channel";
import { isGuess, pickName, type ChannelName } from "./precedence";

// Fictional people: Ada recorded the call (her mic), Bo is the calendar's only other guest.
const ADA = { name: "Ada Andersson", personId: "p-ada" };
const BO = { name: "Bo Berg", personId: "p-bo" };
const CILLA = { name: "Cilla Ceder", personId: "p-cilla" };

const mic: ChannelName = { channel: "mic", who: ADA, certain: true, not: null };
const tabAnyone: ChannelName = { channel: "tab", who: null, certain: false, not: ADA };
const tabBo: ChannelName = { channel: "tab", who: BO, certain: false, not: ADA };

const unnamed = { name: null, namedBy: null };
const voice = (who: { name: string; personId: string }, confidence = 80) => ({ ...who, level: "match" as const, confidence });

describe("pickName with a call side (0097)", () => {
  it("mic lines are the person recording, named with certainty", () => {
    expect(pickName(unnamed, null, mic)).toEqual({ name: ADA.name, source: "channel", needsConfirm: false, personId: ADA.personId });
    // Over the name round and over a recognised voice under 85.
    expect(pickName({ name: "Cilla Ceder", namedBy: "round", personId: CILLA.personId }, null, mic)).toMatchObject({ name: ADA.name, source: "channel" });
    expect(pickName(unnamed, voice(CILLA, 84), mic)).toMatchObject({ name: ADA.name, source: "channel" });
  });

  it("a very sure voice (≥ 85) beats the side's name, mic or tab", () => {
    expect(pickName(unnamed, voice(CILLA, 85), mic)).toMatchObject({ name: CILLA.name, source: "voice", needsConfirm: false });
    expect(pickName(unnamed, voice(CILLA, 92), tabBo)).toMatchObject({ name: CILLA.name, source: "voice" });
    // Even on a label the round named (rule 0's limits don't keep the side's name).
    expect(pickName({ name: "Ada Andersson", namedBy: "round", personId: ADA.personId, enrolled: true }, voice(CILLA, 90), mic)).toMatchObject({ name: CILLA.name, source: "voice" });
  });

  it("the tab's one calendar guest is a suggestion to confirm, never a fact", () => {
    const p = pickName(unnamed, null, tabBo);
    expect(p).toEqual({ name: BO.name, source: "channel", needsConfirm: true, personId: BO.personId });
    expect(isGuess(p)).toBe(true);
    expect(isGuess(pickName(unnamed, null, mic))).toBe(false);
    // A recognised voice (70–84) and the name round come first.
    expect(pickName(unnamed, voice(CILLA, 75), tabBo)).toMatchObject({ name: CILLA.name, source: "voice", needsConfirm: false });
    expect(pickName({ name: "Cilla Ceder", namedBy: "round" }, null, tabBo)).toMatchObject({ name: "Cilla Ceder", source: "round" });
    // A person's "Stämmer" makes it theirs (a human naming).
    expect(pickName({ name: "Bo Berg", namedBy: "human", personId: BO.personId }, null, tabBo)).toMatchObject({ source: "human", needsConfirm: false });
  });

  it("a person's naming still wins over the mic side", () => {
    expect(pickName({ name: "Cilla Ceder", namedBy: "human", personId: CILLA.personId }, null, mic)).toMatchObject({ name: "Cilla Ceder", source: "human" });
    expect(pickName({ name: null, split: true }, null, mic)).toMatchObject({ name: null, source: "label" });
  });

  it("tab lines never get the mic speaker's name: not by voice, round or suggestion", () => {
    expect(pickName(unnamed, voice(ADA, 95), tabAnyone)).toMatchObject({ name: null, source: "label" });
    expect(pickName(unnamed, voice(ADA, 75), tabAnyone)).toMatchObject({ name: null, source: "label" });
    expect(pickName(unnamed, { ...ADA, level: "suggest" }, tabAnyone)).toMatchObject({ name: null, source: "label" });
    expect(pickName({ name: "Ada Andersson", namedBy: "round", personId: ADA.personId }, null, tabAnyone)).toMatchObject({ name: null, source: "label" });
    expect(pickName({ name: "ada  andersson", namedBy: "round" }, null, tabAnyone)).toMatchObject({ name: null, source: "label" });
    // With a calendar guest, Ada's name is still dropped and the guest is suggested instead.
    expect(pickName(unnamed, voice(ADA, 95), tabBo)).toMatchObject({ name: BO.name, needsConfirm: true });
  });

  it("only certain claims: an unknown tab speaker stays the label", () => {
    expect(pickName(unnamed, null, tabAnyone)).toEqual({ name: null, source: "label", needsConfirm: false, personId: null });
  });

  it("without a side: exactly as before", () => {
    expect(pickName(unnamed, voice(ADA, 95), null)).toMatchObject({ name: ADA.name, source: "voice" });
    expect(pickName({ name: "Ada Andersson", namedBy: "round" })).toMatchObject({ name: "Ada Andersson", source: "round" });
  });
});

describe("channelName", () => {
  const call: CallPeople = { mic: new Map([["s1", ADA]]), tab: new Map([["s1", BO]]) };
  it("mic: the recorder, certain; tab: the guest as a suggestion, never the recorder", () => {
    expect(channelName(call, "s1", "mic")).toEqual({ channel: "mic", who: ADA, certain: true, not: null });
    expect(channelName(call, "s1", "tab")).toEqual({ channel: "tab", who: BO, certain: false, not: ADA });
    expect(channelName(call, "s2", "tab")).toEqual({ channel: "tab", who: null, certain: false, not: null });
    expect(channelName(call, "s1", null)).toBeNull();
    expect(channelName(null, "s1", "mic")).toBeNull();
  });
});

describe("labelChannels", () => {
  const seg = (label: string, start: number, end: number, channel: "mic" | "tab" | null) => ({ label, start_ms: start, end_ms: end, channel });
  it("a label's side when one side clearly holds its talk", () => {
    const out = labelChannels(
      [
        seg("a", 0, 9000, "mic"),
        seg("a", 9000, 9500, "tab"), // a short "mm" from the call inside Ada's label
        seg("b", 10_000, 15_000, "tab"),
        seg("c", 0, 4000, "mic"),
        seg("c", 4000, 8000, "tab"), // two people under one label: no side
        seg("d", 0, 1000, "mic"),
        seg("d", 1000, 9000, null), // mostly crosstalk: too little with a side
      ],
      (s) => s.label,
    );
    expect(Object.fromEntries(out)).toEqual({ a: "mic", b: "tab" });
  });
});
