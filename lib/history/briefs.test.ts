import { describe, expect, it, vi } from "vitest";
import type { DashInput, DashItem, DashMeeting } from "@/lib/dashboard/overview";
import type { HistoryMeeting } from "./types";

// Briefs (0083): the pure read-side parts. Fictional companies and names; no API call.

const env = { KILL_SWITCH: false, GLOBAL_DAILY_USD: 25, ANTHROPIC_API_KEY: "test" };
vi.mock("@/lib/env", () => ({ getEnv: () => env }));
vi.mock("@/lib/db/usage", () => ({ dayUsd: async () => 0 }));
vi.mock("@/lib/db/claude-usage", () => ({ recordClaudeUsage: async () => undefined }));

const { ownBriefHistory, briefHistory, visibleBriefs, applyDoneMarks, itemKey, currentBasis } = await import("./briefs-input");
const { scrubHistory } = await import("./digest-input");

/** LEGACY: the role an old meeting with Må-runda hiding on stored; rows under it stay hidden (lib/meetings/legacy-checkin.ts). */
const LEGACY_CHECKIN = "checkin" as never;

const ORG = "00000000-0000-4000-8000-000000000001";
const meeting = (id: string, date: string, over: Partial<DashMeeting> = {}): DashMeeting => ({
  id,
  org_id: ORG,
  started_at: `${date}T09:00:00Z`,
  status: "done",
  is_test: false,
  layout: "format",
  agenda_roles: { "ag-1": LEGACY_CHECKIN, "ag-2": "topic" },
  agenda_labels: { "ag-1": "Incheckning", "ag-2": "Offert" },
  ...over,
});
let pos = 0;
const row = (meeting_id: string, id: string, kind: "decision" | "task", text: string, over: Partial<DashItem> = {}): DashItem => ({
  meeting_id,
  id,
  section: kind === "task" ? "action" : "decision",
  kind,
  text,
  owner: null,
  owner_person_id: null,
  due: null,
  done: false,
  deleted_by_human: false,
  copy_of: null,
  carried_from_meeting: null,
  carried_from_id: null,
  anchor: "ag-2",
  position: pos++,
  ...over,
});

describe("ownBriefHistory", () => {
  const input: DashInput = {
    meetings: [
      meeting("m1", "2026-09-10", { context_id: "c-kvarn", title: "Offertgenomgång" }),
      meeting("m2", "2026-10-08", { context_id: "c-kvarn" }),
      meeting("mt", "2026-10-09", { is_test: true }),
    ],
    items: [
      row("m1", "n1", "decision", "Kvarnbolaget får fast pris"),
      row("m1", "n2", "task", "Skicka offerten", { owner_person_id: "p-ada" }),
      row("m1", "n3", "task", "Boka lokal", {}),
      row("m1", "n9", "decision", "Mår bra", { anchor: "ag-1" }),
      row("m2", "n4", "task", "Skicka offerten", { carried_from_meeting: "m1", carried_from_id: "n2", done: true }),
      row("mt", "n6", "decision", "Testbeslut"),
    ],
    people: [{ id: "p-ada", name: "Ada Kask" }],
  };
  const h = ownBriefHistory(ORG, input, new Map([["c-kvarn", "Kvarnbolaget"]]), new Date("2026-11-01T12:00:00Z"));

  it("keeps names, the customer and the title; no Testmöte, nothing under a check-in", () => {
    expect(h.map((m) => m.id).sort()).toEqual(["m1", "m2"]);
    const m1 = h.find((m) => m.id === "m1")!;
    expect(m1).toMatchObject({ subject: "Kvarnbolaget", title: "Offertgenomgång", source: "simonsays", date: "2026-09-10" });
    expect(m1.items).toContainEqual({ kind: "decision", text: "Kvarnbolaget får fast pris", topic: "Offert", owner: null, done: null });
    expect(JSON.stringify(h)).not.toMatch(/Testbeslut|Mår bra/);
    expect(h.some((m) => m.id === "mt")).toBe(false);
  });

  it("a task's state is NOW: closed later in its carry chain = done; still open = not done; carried copies left out", () => {
    const m1 = h.find((m) => m.id === "m1")!;
    expect(m1.items.find((i) => i.text === "Skicka offerten")).toMatchObject({ owner: "Ada Kask", done: true });
    expect(m1.items.find((i) => i.text === "Boka lokal")).toMatchObject({ done: false });
    expect(h.find((m) => m.id === "m2")!.items.filter((i) => i.kind === "task")).toEqual([]);
  });
});

const hist: HistoryMeeting[] = [
  { id: "p-1", date: "2026-07-01", source: "import", subject: "Kvarnbolaget", items: [{ kind: "report", text: "Ada är rådgivare, en timme i månaden", topic: null, owner: null, done: null }] },
  { id: "p-2", date: "2026-08-05", source: "import", subject: "Kvarnbolaget", items: [{ kind: "task", text: "Skicka prislista", topic: null, owner: "Ada", done: true }] },
  { id: "m-3", date: "2026-10-04", source: "simonsays", subject: "Kvarnbolaget", items: [{ kind: "task", text: "Ringa banken", topic: null, owner: "Ada", done: false }] },
  { id: "p-4", date: "2026-10-20", source: "import", subject: null, items: [{ kind: "topic", text: "Övrigt", topic: null, owner: null, done: null }] },
];

describe("briefHistory", () => {
  it("oldest first, meetings with only topics dropped", () => {
    expect(briefHistory(hist.slice(2), hist.slice(0, 2)).map((m) => m.id)).toEqual(["p-1", "p-2", "m-3"]);
  });
});

describe("Gjort ✓ (0086)", () => {
  const h = briefHistory(hist);
  const mark = { sourceId: "m-3", item: itemKey("Ringa banken"), day: "2026-11-30" };

  it("marks the item done in the history the next build reads, with the day", () => {
    const marked = applyDoneMarks(h, [mark]);
    expect(marked.find((m) => m.id === "m-3")!.items[0]).toMatchObject({ done: true, marked: "2026-11-30" });
  });

  it("hides the marked line at once (the next open line takes the card)", () => {
    const src = { id: "m-3", date: "2026-10-04", source: "simonsays" as const };
    const b = { subject: "K", description: null, brief: "x", next: { kind: "promise" as const, text: "Du lovade att ringa banken.", source: src, item: mark.item }, watch: [{ kind: "plan" as const, text: "Plan", source: src, item: null }], meetings: ["m-3"] };
    const [out] = visibleBriefs([b], h, [mark]);
    expect(out.next?.text).toBe("Plan");
    expect(out.watch).toEqual([]);
  });

  it("item keys ignore case and spacing; old briefs (no version) are not current", () => {
    expect(itemKey("Ringa  banken ")).toBe(itemKey("ringa banken"));
    expect(itemKey("a")).toMatch(/^[0-9a-f]{16}$/);
    expect(currentBasis("v2:abc")).toBe(true);
    expect(currentBasis("0123456789abcdef")).toBe(false);
  });
});

describe("tiers (0083) and what the viewer still reads", () => {
  it("drops a whole brief (text, description, lines) when any of its meetings or line sources is gone", () => {
    const h = briefHistory(hist);
    const src = (id: string) => ({ id, date: "2026-10-04", source: "import" as const });
    const b = (subject: string, meetings: string[], nextSrc: string | null) => ({
      subject,
      description: "beskrivning",
      brief: "x",
      next: nextSrc ? { kind: "promise" as const, text: "n", source: src(nextSrc) } : null,
      watch: [],
      meetings,
    });
    const out = visibleBriefs([b("Gone meeting", ["gone", "p-1"], null), b("Gone line", ["p-1"], "gone"), b("Kept", ["p-1", "m-3"], "m-3"), b("Empty", [], null)], h);
    expect(out.map((x) => x.subject)).toEqual(["Kept"]);
    expect(out[0]).toMatchObject({ description: "beskrivning", next: { text: "n" } });
  });
});

describe("goals keep names out (scrubHistory)", () => {
  it("scrubs known people from texts and drops owners that were a name", () => {
    const out = scrubHistory([hist[2]], ["Ada Kask"]);
    expect(out[0].items[0]).toMatchObject({ text: "Ringa banken", owner: null });
    expect(JSON.stringify(scrubHistory([hist[0]], ["Ada Kask"]))).not.toMatch(/Ada/);
  });
});
