import { describe, expect, it } from "vitest";
import { tailText } from "./prompt";

// Röster (0081): per-line names from recognised voices reach Claude as time-range keys, explained.
const base = { orgName: "Exempelföreningen", notesTabText: "", items: [], locked: [], deletedIds: [], nextId: "n1", final: false };

describe("tailText with voice ranges", () => {
  it("explains a time-range entry only when there is one", () => {
    const withRange = tailText({ ...base, speakerNames: { "S1-speaker_0": "Simon", "S1-speaker_0 00:00:21–00:00:58": "Anna" } });
    expect(withRange).toContain("S1-speaker_0 00:00:21–00:00:58 = Anna");
    expect(withRange).toMatch(/voice recognition: it names that label's lines in that time span/);
    const plain = tailText({ ...base, speakerNames: { "S1-speaker_0": "Simon" } });
    expect(plain).not.toMatch(/voice recognition/);
  });
});
