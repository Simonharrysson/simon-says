import { describe, expect, it } from "vitest";
import type { DocLine, MeetingDocument } from "@/lib/document/model";
import { publicDocument } from "./sanitize";

// The public page's document carries no ids of any kind (fictional data only).

const PERSON = "5b0c2f9e-7d1a-4c3b-9e2f-0a1b2c3d4e5f";
const NOTE = "b6f8e1d2-3c4a-4b5c-8d9e-0f1a2b3c4d5e";

const line = (over: Partial<DocLine>): DocLine => ({
  id: NOTE,
  kind: "fact",
  text: "Lokalen är bokad",
  owner: null,
  ownerPersonId: null,
  due: null,
  dueDate: null,
  doneWhen: null,
  done: false,
  doneBy: null,
  carried: false,
  edited: true,
  docLine: "– Lokalen är bokad",
  copyOf: null,
  ...over,
});

const doc: MeetingDocument = {
  title: "Styrelsemöte",
  startedAt: "2026-11-24T17:00:00.000Z",
  endedAt: "2026-11-24T18:00:00.000Z",
  attendees: ["Anna Berg", "Erik Lund"],
  groups: [
    {
      key: "ag-1",
      label: "Ekonomi",
      role: "topic",
      lines: [
        line({}),
        line({ id: `${NOTE}-task`, kind: "task", text: "Skicka fakturan", owner: "Erik Lund", ownerPersonId: PERSON, done: true, doneBy: "Anna Berg", due: "fredag" }),
      ],
    },
  ],
  tasks: { key: "tasks", label: "Att göra", role: null, lines: [line({ id: `${NOTE}-task-t`, kind: "task", text: "Skicka fakturan", owner: "Erik Lund", ownerPersonId: PERSON, copyOf: `${NOTE}-task` })] },
  empty: false,
};

describe("publicDocument", () => {
  it("keeps the protocol's words, owners and dates", () => {
    const out = publicDocument(doc);
    expect(out.title).toBe("Styrelsemöte");
    expect(out.attendees).toEqual(["Anna Berg", "Erik Lund"]);
    expect(out.groups[0].label).toBe("Ekonomi");
    expect(out.groups[0].lines.map((l) => [l.kind, l.text, l.owner, l.due, l.done])).toEqual([
      ["fact", "Lokalen är bokad", null, null, false],
      ["task", "Skicka fakturan", "Erik Lund", "fredag", true],
    ]);
    expect(out.tasks?.lines[0].text).toBe("Skicka fakturan");
  });

  it("drops every id: line ids are renumbered, person ids and who ticked are gone, a copy still points at its task", () => {
    const out = publicDocument(doc);
    const json = JSON.stringify(out);
    expect(json).not.toContain(NOTE);
    expect(json).not.toContain(PERSON);
    expect(json).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(out.groups[0].lines.map((l) => l.id)).toEqual(["l1", "l2"]);
    expect(out.tasks?.lines[0]).toMatchObject({ id: "l3", copyOf: "l2", ownerPersonId: null });
    expect(out.groups[0].lines[1]).toMatchObject({ ownerPersonId: null, doneBy: null, edited: false });
  });
});
