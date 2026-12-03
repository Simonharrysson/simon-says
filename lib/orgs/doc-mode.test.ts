import { describe, expect, it } from "vitest";
import { docModeOf, doclessStartOptions, isDocMode, startsDocless } from "./doc-mode";

describe("doc mode (0074)", () => {
  it("reads the org's mode; anything else, or a row from before 0074, is Drive", () => {
    expect(docModeOf({ doc_mode: "simon_says" })).toBe("simon_says");
    expect(docModeOf({ doc_mode: "drive" })).toBe("drive");
    expect(docModeOf({})).toBe("drive");
    expect(docModeOf(null)).toBe("drive");
    expect(docModeOf({ doc_mode: "onedrive" })).toBe("drive");
    expect(isDocMode("simon_says")).toBe(true);
    expect(isDocMode("onedrive")).toBe(false);
    expect(isDocMode(1)).toBe(false);
  });

  it("starts every förening and Företag docless, whatever its mode (PR D); Privat has its own rule", () => {
    expect(startsDocless({ doc_mode: "simon_says", kind: "forening" })).toBe(true);
    expect(startsDocless({ doc_mode: "simon_says", kind: "foretag" })).toBe(true);
    expect(startsDocless({ doc_mode: "drive", kind: "forening" })).toBe(true);
    expect(startsDocless({ doc_mode: "drive", kind: "foretag" })).toBe(true);
    expect(startsDocless({ kind: "forening" })).toBe(true);
    expect(startsDocless({ doc_mode: "simon_says", kind: "privat" })).toBe(false);
    expect(startsDocless(undefined)).toBe(false);
  });

  it("drops every Doc-only start option a stale page could send, keeps who the meeting is for and its template", () => {
    const opts = doclessStartOptions({
      agendaDocId: "doc-123",
      agendaCreatedByApp: true,
      formatProfileId: "fp-1",
      formatKind: "veckomote" as const,
      goalIds: ["g1"],
      transcriptInDoc: true,
      withDoc: true,
      docMode: "none" as const,
      groupId: "grp",
      private: true,
      isTest: false,
      calendarEventId: "ev",
      attendeeIds: ["u1"],
      captureSource: "call" as const,
      inviteAttendees: false,
    });
    expect(opts).toEqual({
      formatProfileId: "fp-1",
      formatKind: "veckomote",
      goalIds: ["g1"],
      groupId: "grp",
      private: true,
      isTest: false,
      calendarEventId: "ev",
      attendeeIds: ["u1"],
      captureSource: "call",
      inviteAttendees: false,
    });
  });
});
