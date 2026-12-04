import { describe, expect, it } from "vitest";
import { channelName, labelChannels, type CallPeople } from "./channel";
import { pickName, type ChannelName } from "./precedence";

// Fictional people: Ada recorded the call (her mic), Bo is the calendar's only other guest.
const ADA = { name: "Ada Andersson", personId: "p-ada" };
const BO = { name: "Bo Berg", personId: "p-bo" };
const CILLA = { name: "Cilla Ceder", personId: "p-cilla" };

const mic: ChannelName = { channel: "mic", who: ADA, not: null };
const tabAnyone: ChannelName = { channel: "tab", who: null, not: ADA };
const tabBo: ChannelName = { channel: "tab", who: BO, not: ADA };
const micNotBo: ChannelName = { channel: "mic", who: ADA, not: BO };

const unnamed = { name: null, namedBy: null };
const voice = (who: { name: string; personId: string }, confidence = 80) => ({ ...who, level: "match" as const, confidence });

describe("pickName with a call side (0097)", () => {
  it("mic lines are the person recording, named with certainty", () => {
    expect(pickName(unnamed, null, mic)).toEqual({ name: ADA.name, source: "channel", needsConfirm: false, personId: ADA.personId });
    // Over the name round and over a recognised voice, even a very sure one.
    expect(pickName({ name: "Cilla Ceder", namedBy: "round", personId: CILLA.personId }, null, mic)).toMatchObject({ name: ADA.name, source: "channel" });
    expect(pickName(unnamed, voice(CILLA, 95), mic)).toMatchObject({ name: ADA.name, source: "channel" });
  });

  it("the tab's one other guest is certain", () => {
    expect(pickName(unnamed, null, tabBo)).toMatchObject({ name: BO.name, source: "channel", needsConfirm: false, personId: BO.personId });
  });

  it("a person's naming still wins", () => {
    expect(pickName({ name: "Cilla Ceder", namedBy: "human", personId: CILLA.personId }, null, mic)).toMatchObject({ name: "Cilla Ceder", source: "human" });
    expect(pickName({ name: "Cilla Ceder", namedBy: null }, null, tabBo)).toMatchObject({ name: "Cilla Ceder", source: "human" });
    // "Inte samma person": the label stays as it is.
    expect(pickName({ name: null, split: true }, null, mic)).toMatchObject({ name: null, source: "label" });
  });

  it("tab lines never get the mic speaker's name: not by voice, round or suggestion", () => {
    expect(pickName(unnamed, voice(ADA, 95), tabAnyone)).toMatchObject({ name: null, source: "label" });
    expect(pickName(unnamed, voice(ADA, 75), tabAnyone)).toMatchObject({ name: null, source: "label" });
    expect(pickName(unnamed, { ...ADA, level: "suggest" }, tabAnyone)).toMatchObject({ name: null, source: "label" });
    expect(pickName({ name: "Ada Andersson", namedBy: "round", personId: ADA.personId }, null, tabAnyone)).toMatchObject({ name: null, source: "label" });
    // By name when the round had no person: still Ada.
    expect(pickName({ name: "ada  andersson", namedBy: "round" }, null, tabAnyone)).toMatchObject({ name: null, source: "label" });
  });

  it("and vice versa: mic lines never get the tab guest's name (the mic's own name wins anyway)", () => {
    expect(pickName(unnamed, voice(BO, 95), micNotBo)).toMatchObject({ name: ADA.name, source: "channel" });
    // A mic side whose recorder has no name: names nobody, still rules Bo out.
    expect(pickName(unnamed, voice(BO, 95), { channel: "mic", who: null, not: BO })).toMatchObject({ name: null, source: "label" });
  });

  it("Röster still names people inside the tab side; the round too", () => {
    expect(pickName(unnamed, voice(CILLA, 80), tabAnyone)).toMatchObject({ name: CILLA.name, source: "voice" });
    expect(pickName({ name: "Cilla Ceder", namedBy: "round", personId: CILLA.personId }, null, tabAnyone)).toMatchObject({ name: "Cilla Ceder", source: "round" });
    expect(pickName(unnamed, { ...CILLA, level: "suggest" }, tabAnyone)).toMatchObject({ name: CILLA.name, source: "suggest", needsConfirm: true });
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
  it("a side as who it is and who it can't be", () => {
    expect(channelName(call, "s1", "mic")).toEqual({ channel: "mic", who: ADA, not: BO });
    expect(channelName(call, "s1", "tab")).toEqual({ channel: "tab", who: BO, not: ADA });
    // Another session (another recorder, no known guest): no names, no rules.
    expect(channelName(call, "s2", "tab")).toEqual({ channel: "tab", who: null, not: null });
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
