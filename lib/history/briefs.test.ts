import { describe, expect, it, vi } from "vitest";
import type { DashInput, DashItem, DashMeeting } from "@/lib/dashboard/overview";
import type { HistoryMeeting } from "./types";

// Briefs (0083): the pure parts and one scripted call. Fictional companies and names; no API call.

const env = { KILL_SWITCH: false, GLOBAL_DAILY_USD: 25, ANTHROPIC_API_KEY: "test" };
vi.mock("@/lib/env", () => ({ getEnv: () => env }));
vi.mock("@/lib/db/usage", () => ({ dayUsd: async () => 0 }));
vi.mock("@/lib/db/claude-usage", () => ({ recordClaudeUsage: async () => undefined }));

const { ownBriefHistory, briefHistory, buildBriefUserText, finalizeBriefs, fitSentences, subjectDetail, visibleBriefs, applyDoneMarks, itemKey, inferred, hostOf, currentBasis, BRIEF_SYSTEM_PROMPT } = await import("./briefs-input");
const { scrubHistory } = await import("./digest-input");
const { buildBriefs } = await import("./briefs");
const { scriptedClient } = await import("@/scripts/lib/goals-scripted");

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

describe("briefHistory / the user text", () => {
  it("oldest first, meetings with only topics dropped", () => {
    expect(briefHistory(hist.slice(2), hist.slice(0, 2)).map((m) => m.id)).toEqual(["p-1", "p-2", "m-3"]);
  });

  it("refs M1…, today, the viewer, task states; no förening-only wording in the prompt", () => {
    const text = buildBriefUserText(briefHistory(hist), { today: "2026-12-01", viewer: "Ada Kask", orgName: "Kask Konsult", orgKind: "företag" });
    expect(text).toContain("Idag: 2026-12-01.");
    expect(text).toContain("### M3 · 2026-10-04 · Simon Says-möte · Ämne/kund: Kvarnbolaget");
    // An open task carries no state: the notes never say it wasn't done.
    expect(text).toContain("- M3.1 (Ada) Ringa banken\n");
    expect(text).not.toMatch(/ej klar|status okänd/);
    expect(text).toContain("- M2.1 (Ada) Skicka prislista [klar enligt anteckningarna]");
    expect(text).toContain("Du skriver för: Ada Kask");
    expect(BRIEF_SYSTEM_PROMPT).not.toMatch(/förening/i);
    expect(BRIEF_SYSTEM_PROMPT).toMatch(/Every claim must come from the notes/);
    expect(BRIEF_SYSTEM_PROMPT).toMatch(/only certain claims/);
  });
});

describe("finalizeBriefs", () => {
  const h = briefHistory(hist);
  const line = (text: string, ref: string, kind: "promise" | "plan" | "money" | "deadline" | "parked" | "decision" = "promise") => ({ kind, text, ref });
  const subject = (over: Record<string, unknown> = {}) => ({
    subject: "Kvarnbolaget",
    description: "Kvarn i Järla",
    website: null as string | null,
    brief: "Du är rådgivare åt Ada, en timme i månaden.",
    next: line("Du lovade att ringa banken.", "M3.1"),
    watch: [] as ReturnType<typeof line>[],
    meetings: ["M1", "M2", "M3"],
    ...over,
  });

  it("maps refs to sources (id, date, kind), keeps the item key and the meetings", () => {
    const [b] = finalizeBriefs({ subjects: [subject()] }, h);
    expect(b.next).toEqual({ kind: "promise", text: "Du lovade att ringa banken.", source: { id: "m-3", date: "2026-10-04", source: "simonsays" }, item: itemKey("Ringa banken") });
    expect(b.meetings).toEqual(["p-1", "p-2", "m-3"]);
  });

  it("drops lines with an unknown ref, over 110 characters, a promise whose item is done or unknown, duplicates; at most 3 watch lines", () => {
    const [b] = finalizeBriefs(
      {
        subjects: [
          subject({
            next: line("Du lovade en prislista.", "M2.1"),
            watch: [line("Okänd källa", "M9"), line("x".repeat(111), "M1"), line("Löfte utan punkt", "M1", "promise"), line("A", "M1", "plan"), line("A", "M1", "plan"), line("B", "M1", "money"), line("C", "M3", "deadline"), line("D", "M3", "parked")],
          }),
        ],
      },
      h,
    );
    // The done promise is gone; the first watch line takes the card's place.
    expect(b.next?.text).toBe("A");
    expect(b.watch.map((w) => w.text)).toEqual(["B", "C"]);
  });

  it("never an inferred status: lines and brief sentences with one are dropped", () => {
    const [b] = finalizeBriefs(
      {
        subjects: [
          subject({
            brief: "Du är rådgivare åt Ada. Nu väntar Ada på ditt förslag. Banken är försenad.",
            next: line("Försenat: ring banken.", "M3.1"),
            watch: [line("Inte gjort än: prislistan.", "M1", "plan"), line("Snart dags för nästa möte.", "M1", "plan"), line("Ada ville ha ett nytt möte i december.", "M1", "plan")],
          }),
        ],
      },
      h,
    );
    expect(b.brief).toBe("Du är rådgivare åt Ada.");
    expect(b.next?.text).toBe("Ada ville ha ett nytt möte i december.");
    expect(b.watch).toEqual([]);
    for (const s of ["Försenat", "inte gjort", "Väntar på dig", "Snart", "dags att boka", "fortfarande öppet", "Overdue"]) expect(inferred(s)).toBe(true);
    expect(inferred("Du lovade Gunnar ett skriftligt förslag.")).toBe(false);
    expect(inferred("Sara behöver offerten senast 12 dec.")).toBe(false);
  });

  it("briefs: whole sentences, at most 3 and 45 words; a description over 4 words dropped; subjects once", () => {
    const long = `${"ord ".repeat(30).trim()}. ${"mer ".repeat(40).trim()}.`;
    const out = finalizeBriefs(
      {
        subjects: [
          subject({ subject: "Lugn", brief: long, description: "en alldeles för lång beskrivning" }),
          subject({ subject: "Fyra", brief: "Ett. Två. Tre. Fyra." }),
          subject({ subject: "lugn" }),
          subject({ subject: "Tom", brief: "   " }),
        ],
      },
      h,
    );
    expect(out.map((b) => b.subject)).toEqual(["Lugn", "Fyra"]);
    expect(out[0].brief.split(" ")).toHaveLength(30);
    expect(out[0].description).toBeNull();
    expect(out[1].brief).toBe("Ett. Två. Tre.");
  });

  it("a website only when the subject's notes write it out", () => {
    const withSite: HistoryMeeting[] = [{ id: "p-9", date: "2026-11-01", source: "import", subject: "Kvarn", items: [{ kind: "report", text: "Nya sajten kvarnbolaget.se är uppe", topic: null, owner: null, done: null }] }];
    expect(finalizeBriefs({ subjects: [subject({ next: null, meetings: ["M1"], website: "https://www.Kvarnbolaget.se/" })] }, withSite)[0].website).toBe("kvarnbolaget.se");
    expect(finalizeBriefs({ subjects: [subject({ next: null, meetings: ["M1"], website: "annan.se" })] }, withSite)[0].website).toBeNull();
    expect(hostOf("http://localhost")).toBeNull();
    expect(hostOf("www.a.se/x?y")).toBe("a.se");
  });

  it("fitSentences: null when even the first sentence is too long", () => {
    expect(fitSentences("a b c. d e.", 3)).toBe("a b c.");
    expect(fitSentences("a b c d.", 3)).toBeNull();
  });

  it("subjectDetail: the brief's meetings newest first with decisions and tasks from the rows (done only when certain)", () => {
    const [b] = finalizeBriefs({ subjects: [subject()] }, h);
    const d = subjectDetail(b, h);
    expect(d.meetings.map((m) => m.id)).toEqual(["m-3", "p-2", "p-1"]);
    expect(d.meetings[0].tasks).toEqual([{ text: "Ringa banken", owner: "Ada", done: null }]);
    expect(d.meetings[1].tasks).toEqual([{ text: "Skicka prislista", owner: "Ada", done: true }]);
  });
});

describe("Gjort ✓ (0086)", () => {
  const h = briefHistory(hist);
  const mark = { sourceId: "m-3", item: itemKey("Ringa banken"), day: "2026-11-30" };

  it("marks the item done in the history the next build reads, with the day", () => {
    const marked = applyDoneMarks(h, [mark]);
    expect(marked.find((m) => m.id === "m-3")!.items[0]).toMatchObject({ done: true, marked: "2026-11-30" });
    const text = buildBriefUserText(marked, { today: "2026-12-01", viewer: null, orgName: "X", orgKind: "företag" });
    expect(text).toContain("Ringa banken [markerad gjord i appen 2026-11-30]");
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
            website: null,
            next: { kind: "promise", text: "Du lovade att ringa banken.", ref: "M3.1" },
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
