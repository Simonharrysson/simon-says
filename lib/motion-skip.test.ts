import { describe, expect, it } from "vitest";
import { isSkippedViewTransition } from "./motion-skip";

describe("a skipped view transition is not an error", () => {
  it("matches Chrome's aborted and skipped transitions, with or without the reason", () => {
    const err = (message: string, name = "InvalidStateError") => Object.assign(new Error(message), { name });
    expect(isSkippedViewTransition(err("Transition was aborted because of invalid state. Viewport size changed"))).toBe(true);
    expect(isSkippedViewTransition(err("Transition was aborted because of invalid state"))).toBe(true);
    expect(isSkippedViewTransition(err("Skipping view transition because viewport size changed."))).toBe(true);
  });

  it("leaves every other error alone", () => {
    expect(isSkippedViewTransition(Object.assign(new Error("Transition was aborted because of invalid state"), { name: "TypeError" }))).toBe(false);
    expect(isSkippedViewTransition(Object.assign(new Error("Something else"), { name: "InvalidStateError" }))).toBe(false);
    expect(isSkippedViewTransition(null)).toBe(false);
    expect(isSkippedViewTransition("Transition was aborted because of invalid state")).toBe(false);
  });
});
