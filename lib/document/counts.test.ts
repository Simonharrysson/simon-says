import { describe, expect, it } from "vitest";
import { documentCounts, lineFamily } from "./counts";
import type { DocLine, MeetingDocument } from "./model";

// Fictional lines only.
const line = (over: Partial<DocLine> & Pick<DocLine, "id" | "kind">): DocLine => ({
  text: over.id,
  owner: null,
  ownerPersonId: null,
  due: null,
  dueDate: null,
  doneWhen: null,
  done: false,
  doneBy: null,
  carried: false,
  edited: false,
  docLine: over.id,
  copyOf: null,
  ...over,
});

const doc: MeetingDocument = {
  title: null,
  startedAt: "2026-12-01T18:00:00Z",
  endedAt: null,
  attendees: [],
  empty: false,
  groups: [
    { key: "ag-1", label: "Från förra veckan", role: null, lines: [line({ id: "c1", kind: "task", carried: true, done: true })] },
    {
      key: "ag-2",
      label: "Hackathon",
      role: null,
      lines: [line({ id: "n1", kind: "fact" }), line({ id: "n2", kind: "decision" }), line({ id: "n3", kind: "task", done: true }), line({ id: "p1", kind: "task" })],
    },
  ],
  tasks: { key: "tasks", label: "Vad ska vi göra till nästa gång?", role: null, lines: [line({ id: "n3-t", kind: "task", done: true, copyOf: "n3" }), line({ id: "p1-t", kind: "task", copyOf: "p1" })] },
};

describe("documentCounts", () => {
  it("each decision and this meeting's task once: a tasks-section copy is the same task, a carried one is last time's", () => {
    expect(documentCounts(doc)).toEqual({ decisions: 1, tasks: 2, done: 1 });
  });
});

describe("lineFamily", () => {
  it("a task and its copy share one key (a tick on either shows on both); anything else is itself", () => {
    expect(lineFamily({ id: "n3", copyOf: null })).toBe("n3");
    expect(lineFamily({ id: "n3-t", copyOf: "n3" })).toBe("n3");
    expect(lineFamily({ id: "n2", copyOf: null })).toBe("n2");
  });
});
