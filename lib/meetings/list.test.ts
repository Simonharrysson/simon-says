import { describe, expect, it } from "vitest";
import { splitMeetings, MEETINGS_SHOWN } from "@/components/views/OrgDetailView";
import { splitEntries } from "@/components/views/MeetingCards";
import { countItems } from "./list";
import type { ChainItem } from "./summary";

const item = (over: Partial<ChainItem>): ChainItem => ({
  meeting_id: "m1",
  id: "n1",
  section: "decision",
  kind: null,
  done: false,
  deleted_by_human: false,
  copy_of: null,
  carried_from_meeting: null,
  carried_from_id: null,
  ...over,
});

describe("countItems", () => {
  it("counts primary decisions and the tasks written in the meeting", () => {
    const counts = countItems([
      item({ id: "n1", kind: "decision" }),
      item({ id: "n2", section: "action" }), // legacy task row
      item({ id: "n3", kind: "task" }),
      item({ id: "n3-t", kind: "task", copy_of: "n3" }), // tasks-section copy
      item({ id: "n4", kind: "task", deleted_by_human: true }),
      item({ id: "c1", kind: "task", carried_from_meeting: "m0", carried_from_id: "n9" }), // Från förra veckan
      item({ meeting_id: "m2", id: "n1", kind: "decision" }),
    ]);
    expect(counts.get("m1")).toEqual({ decisions: 1, tasks: 2 });
    expect(counts.get("m2")).toEqual({ decisions: 1, tasks: 0 });
  });
});

describe("splitMeetings", () => {
  const day = (n: number) => new Date(Date.UTC(2026, 10, n)).toISOString();
  const m = (id: string, n: number, status: "live" | "ending" | "done" | "abandoned" = "done") => ({
    id,
    status,
    started_at: day(n),
    ended_at: status === "done" ? day(n) : null,
    doc_id: "d",
    started_by: null,
  });

  it("newest first, five shown, the rest under Visa fler; finished Testmöten apart", () => {
    const meetings = [m("a", 1), m("b", 2), m("c", 3), m("d", 4), m("e", 5), m("f", 6), m("g", 7), m("t1", 8), m("t2", 9, "live")];
    const info = Object.fromEntries(meetings.map((x) => [x.id, { title: null, isTest: x.id.startsWith("t"), decisions: 0, tasks: 0 }]));
    const { shown, more, tests } = splitMeetings(meetings, info);
    expect(MEETINGS_SHOWN).toBe(5);
    // A running Testmöte stays in the list (it has controls).
    expect(shown.map((x) => x.id)).toEqual(["t2", "g", "f", "e", "d"]);
    expect(more.map((x) => x.id)).toEqual(["c", "b", "a"]);
    expect(tests.map((x) => x.id)).toEqual(["t1"]);
  });

  it("without the info everything is a real meeting", () => {
    expect(splitMeetings([m("a", 1)], undefined)).toEqual({ shown: [m("a", 1)], more: [], tests: [] });
  });

  it("imported protocols join the timeline by date; a running meeting stays on top", () => {
    const meetings = [m("a", 1), m("b", 5), m("live", 2, "live")];
    const card = (id: string, date: string) => ({ id, date, title: null, takeaways: [], attendees: [] });
    const { shown, more, tests } = splitEntries(meetings, [card("p1", "2026-11-03"), card("p2", "2026-10-01"), card("p3", "2026-11-04"), card("p4", "2026-09-01")], undefined);
    const key = (e: (typeof shown)[number]) => (e.kind === "meeting" ? e.meeting.id : e.card.id);
    expect(shown.map(key)).toEqual(["live", "b", "p3", "p1", "a"]);
    expect(more.map(key)).toEqual(["p2", "p4"]);
    expect(tests).toEqual([]);
  });
});
