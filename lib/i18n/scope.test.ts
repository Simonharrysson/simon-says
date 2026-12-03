import { describe, expect, it } from "vitest";
import { messages } from "./messages";
import { scopeOf, scopedMessages } from "./scope";

describe("message scope (the share link's page, 0092)", () => {
  it("/p and below is the share scope; nothing else", () => {
    expect(scopeOf("/p/abc")).toBe("share");
    expect(scopeOf("/p")).toBe("share");
    for (const p of ["/privat", "/orgs/x/mote/y", "/", "/p-x", "/api/p/x"]) expect(scopeOf(p)).toBeNull();
  });

  it("sends only common and the protocol's strings: nothing from summaries, speaking time, transcripts or the sharing popover", () => {
    for (const locale of ["sv", "en"] as const) {
      const out = scopedMessages(messages[locale], "share");
      expect(Object.keys(out).sort()).toEqual(["common", "document"]);
      expect(out.document).not.toHaveProperty("share");
      expect(out.document?.title).toBe(messages[locale].document.title);
      const json = JSON.stringify(out);
      for (const s of ["procent av taltiden", "of the speaking time", messages.sv.home.meeting.aiTitle, messages.sv.home.meeting.momentLink]) {
        expect(json).not.toContain(s.split("{")[0]);
      }
    }
  });
});
