import { describe, expect, it } from "vitest";
import { isUserOwner } from "./owner";

describe("isUserOwner: is a Privat task the recording user's own", () => {
  it("no owner is never mine (a task said generally, 'vi borde…')", () => {
    expect(isUserOwner(null, "Kim Testsson")).toBe(false);
    expect(isUserOwner("", "Kim Testsson")).toBe(false);
    expect(isUserOwner("  ", null)).toBe(false);
  });
  it("named as the user: full name or first name, any case", () => {
    expect(isUserOwner("Kim Testsson", "Kim Testsson")).toBe(true);
    expect(isUserOwner("kim", "Kim Testsson")).toBe(true);
    expect(isUserOwner("Kim.", "Kim  Testsson")).toBe(true);
  });
  it("someone else is not mine", () => {
    expect(isUserOwner("Martin", "Kim Testsson")).toBe(false);
    expect(isUserOwner("Kim Annan", "Kim Testsson")).toBe(false);
    expect(isUserOwner("Martin", null)).toBe(false);
  });
  it("'jag' / 'me' means the user, also without a known name", () => {
    expect(isUserOwner("jag", null)).toBe(true);
    expect(isUserOwner("Me", "Kim Testsson")).toBe(true);
  });
});
