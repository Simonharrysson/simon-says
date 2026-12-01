import { describe, expect, it, vi } from "vitest";
import type { DashInput, DashItem, DashMeeting } from "@/lib/dashboard/overview";
import type { HistoryMeeting } from "./types";

// Briefs (0083): the pure parts and one scripted call. Fictional companies and names; no API call.

const env = { KILL_SWITCH: false, GLOBAL_DAILY_USD: 25, ANTHROPIC_API_KEY: "test" };
vi.mock("@/lib/env", () => ({ getEnv: () => env }));
vi.mock("@/lib/db/usage", () => ({ dayUsd: async () => 0 }));
vi.mock("@/lib/db/claude-usage", () => ({ recordClaudeUsage: async () => undefined }));

const { ownBriefHistory, briefHistory, buildBriefUserText, finalizeBriefs, fitSentences, subjectDetail, briefTier, visibleBriefs, everyMemberReads, BRIEF_SYSTEM_PROMPT } = await import("./briefs-input");
const { scrubHistory } = await import("./digest-input");
const { buildBriefs } = await import("./briefs");
const { scriptedClient } = await import("@/scripts/lib/goals-scripted");

const ORG = "00000000-0000-4000-8000-000000000001";
const meeting = (id: string, date: string, over: Partial<DashMeeting> = {}): DashMeeting => ({
  id,
  org_id: ORG,
  started_at: `${date}T09:00:00Z`,
  status: "done",
  is_test: false,
  layout: "format",
  agenda_roles: { "ag-1": "checkin", "ag-2": "topic" },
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

describe("briefHistory / the user text", () => {
  it("oldest first, meetings with only topics dropped", () => {
    expect(briefHistory(hist.slice(2), hist.slice(0, 2)).map((m) => m.id)).toEqual(["p-1", "p-2", "m-3"]);
  });

  it("refs M1…, today, the viewer, task states; no förening-only wording in the prompt", () => {
    const text = buildBriefUserText(briefHistory(hist), { today: "2026-12-01", viewer: "Ada Kask", orgName: "Kask Konsult", orgKind: "företag" });
    expect(text).toContain("Idag: 2026-12-01.");
    expect(text).toContain("### M3 · 2026-10-04 · Simon Says-möte · Ämne/kund: Kvarnbolaget");
    expect(text).toContain("(Ada) Ringa banken [ej klar]");
    expect(text).toContain("Du skriver för: Ada Kask");
    expect(BRIEF_SYSTEM_PROMPT).not.toMatch(/förening/i);
    expect(BRIEF_SYSTEM_PROMPT).toMatch(/Every claim must come from the notes/);
  });
});

describe("finalizeBriefs", () => {
  const h = briefHistory(hist);
  const line = (text: string, source: string, kind = "promise" as const) => ({ kind, text, source });
  const subject = (over: Record<string, unknown> = {}) => ({
    subject: "Kvarnbolaget",
    description: "Kvarn och bageri i Järla",
    brief: "Du är rådgivare sedan juli, en timme i månaden. Nu gäller bankfrågan.",
    urgency: "later" as const,
    next: line("Ring banken, som du lovade 4 okt", "M3"),
    watch: [] as ReturnType<typeof line>[],
    meetings: ["M1", "M2", "M3"],
    ...over,
  });

  it("maps refs to sources (id, date, kind) and keeps the meetings", () => {
    const [b] = finalizeBriefs({ subjects: [subject()] }, h);
    expect(b.next).toEqual({ kind: "promise", text: "Ring banken, som du lovade 4 okt", source: { id: "m-3", date: "2026-10-04", source: "simonsays" } });
    expect(b.meetings).toEqual(["p-1", "p-2", "m-3"]);
  });

  it("drops lines with an unknown source or over 110 characters, a promise whose tasks are all done, duplicates; at most 3 watch lines", () => {
    const [b] = finalizeBriefs(
      {
        subjects: [
          subject({
            next: line("Skicka prislistan", "M2"),
            watch: [line("Okänd källa", "M9"), line("x".repeat(111), "M1"), line("A", "M1", "plan" as never), line("A", "M1", "plan" as never), line("B", "M1", "money" as never), line("C", "M3", "deadline" as never), line("D", "M3", "parked" as never)],
          }),
        ],
      },
      h,
    );
    expect(b.next).toBeNull();
    expect(b.watch.map((w) => w.text)).toEqual(["A", "B", "C"]);
  });

  it("briefs cut to whole sentences within 60 words; a long description dropped; subjects once, by urgency", () => {
    const long = `${"ord ".repeat(30).trim()}. ${"mer ".repeat(40).trim()}.`;
    const out = finalizeBriefs(
      {
        subjects: [
          subject({ subject: "Lugn", brief: long, urgency: "quiet", description: "en alldeles för lång beskrivning av dem här" }),
          subject({ subject: "Bråttom", urgency: "overdue" }),
          subject({ subject: "bråttom", urgency: "soon" }),
          subject({ subject: "Tom", brief: "   " }),
        ],
      },
      h,
    );
    expect(out.map((b) => b.subject)).toEqual(["Bråttom", "Lugn"]);
    expect(out[1].brief.split(" ")).toHaveLength(30);
    expect(out[1].description).toBeNull();
  });

  it("fitSentences: null when even the first sentence is too long", () => {
    expect(fitSentences("a b c. d e.", 3)).toBe("a b c.");
    expect(fitSentences("a b c d.", 3)).toBeNull();
  });

  it("subjectDetail: the brief's meetings newest first with decisions and tasks from the rows", () => {
    const [b] = finalizeBriefs({ subjects: [subject()] }, h);
    const d = subjectDetail(b, h);
    expect(d.meetings.map((m) => m.id)).toEqual(["m-3", "p-2", "p-1"]);
    expect(d.meetings[0].tasks).toEqual([{ text: "Ringa banken", owner: "Ada", done: false }]);
  });
});

describe("tiers (0083) and what the viewer still reads", () => {
  it("the most specific tier: Bara jag → the user's own; admins-only or legacy-under-tree → admins; else alla", () => {
    expect(briefTier("u1", ["org", "me"], false)).toBe("user:u1");
    expect(briefTier("u1", ["org", "admins"], false)).toBe("admins");
    expect(briefTier("u1", [null], true)).toBe("admins");
    expect(briefTier("u1", [null, "org"], false)).toBe("alla");
    expect(briefTier("u1", [], true)).toBe("alla");
    expect(everyMemberReads("org", true)).toBe(true);
    expect(everyMemberReads(null, true)).toBe(false);
    expect(everyMemberReads("admins", false)).toBe(false);
  });

  it("drops a whole brief (text, description, lines) when any of its meetings or line sources is gone", () => {
    const h = briefHistory(hist);
    const src = (id: string) => ({ id, date: "2026-10-04", source: "import" as const });
    const b = (subject: string, meetings: string[], nextSrc: string | null) => ({
      subject,
      description: "beskrivning",
      brief: "x",
      urgency: "later" as const,
      next: nextSrc ? { kind: "promise" as const, text: "n", source: src(nextSrc) } : null,
      watch: [],
      meetings,
    });
    const out = visibleBriefs([b("Gone meeting", ["gone", "p-1"], null), b("Gone line", ["p-1"], "gone"), b("Kept", ["p-1", "m-3"], "m-3"), b("Empty", [], null)], h);
    expect(out.map((x) => x.subject)).toEqual(["Kept"]);
    expect(out[0]).toMatchObject({ description: "beskrivning", next: { text: "n" } });
  });

  it("a shared tier speaks to the organisation, never 'du'", () => {
    const text = buildBriefUserText(briefHistory(hist), { today: "2026-12-01", viewer: null, orgName: "X", orgKind: "förening" });
    expect(text).toMatch(/skriv "ni"/);
    expect(text).not.toMatch(/Du skriver för: /);
  });
});

describe("goals keep names out (scrubHistory)", () => {
  it("scrubs known people from texts and drops owners that were a name", () => {
    const out = scrubHistory([hist[2]], ["Ada Kask"]);
    expect(out[0].items[0]).toMatchObject({ text: "Ringa banken", owner: null });
    expect(JSON.stringify(scrubHistory([hist[0]], ["Ada Kask"]))).not.toMatch(/Ada/);
  });
});

describe("buildBriefs (scripted)", () => {
  it("one call, finalized answer", async () => {
    const client = scriptedClient([
      {
        subjects: [
          {
            subject: "Kvarnbolaget",
            description: null,
            brief: "Du är rådgivare sedan juli.",
            urgency: "soon",
            next: { kind: "promise", text: "Ring banken", source: "M3" },
            watch: [],
            meetings: ["M3"],
          },
        ],
      },
    ]);
    const res = await buildBriefs({ orgId: null, history: briefHistory(hist), context: { today: "2026-12-01", viewer: "Ada", orgName: "X", orgKind: "företag" } }, { client });
    expect(client.calls).toBe(1);
    expect(res.ok && res.briefs[0]).toMatchObject({ subject: "Kvarnbolaget", next: { source: { id: "m-3" } } });
    expect(await buildBriefs({ orgId: null, history: [], context: { today: "2026-12-01", viewer: null, orgName: "X", orgKind: "företag" } }, { client })).toMatchObject({ ok: false, error: "empty" });
  });
});
