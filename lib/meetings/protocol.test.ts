import { describe, expect, it } from "vitest";
import { humanDocTurnsOn, protocolDefaultOn } from "./protocol";

describe("Skriv inte i protokollet: the start screen's default", () => {
  it("is on for a member who isn't an admin, off for an admin", () => {
    expect(protocolDefaultOn(false)).toBe(true);
    expect(protocolDefaultOn(true)).toBe(false);
  });

  it("a Doc a person wrote in the folder turns it on, only while nobody touched the switch", () => {
    expect(humanDocTurnsOn(false, { prepared: false })).toBe(true);
    expect(humanDocTurnsOn(true, { prepared: false })).toBe(false);
  });

  it("an agenda Simon Says prepared (made to be written in), or nothing found, never does", () => {
    expect(humanDocTurnsOn(false, { prepared: true })).toBe(false);
    expect(humanDocTurnsOn(false, null)).toBe(false);
  });
});
