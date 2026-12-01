import type { CustomerCard } from "@/lib/customers/cards";
import type { Brief, BriefSource } from "@/lib/history/types";

// Fictional customers for the /design Kunder grid (an advisory firm and its customers). No real
// company, person or content: the same invented world as scripts/lib/briefs-fixtures.ts. Lines are
// dated facts from the notes, never a status.

const src = (id: string, date: string, source: BriefSource["source"] = "import"): BriefSource => ({ id, date, source });

const bergvik: Brief = {
  subject: "Bergvik Cykel",
  description: "Cykelverkstad i Nacka",
  brief: "Du är rådgivare åt Johan sedan juli, en timme i månaden för 600 kr. Verkstaden har fyra anställda. Lagret räknades till ca 240 000 kr i oktober.",
  next: { kind: "promise", text: "Du lovade Johan en mall för lagerinventering.", source: src("a4", "2026-10-07"), item: "0123456789abcdef" },
  watch: [
    { kind: "parked", text: "En andra mekaniker parkerades till februari.", source: src("a4", "2026-10-07"), item: "1123456789abcdef" },
    { kind: "decision", text: "Rea på gamla delar diskuterades, utan beslut.", source: src("a4", "2026-10-07"), item: "2123456789abcdef" },
  ],
  meetings: ["a1", "a2", "a3", "a4"],
  website: null,
  customerId: null,
};

const tallbo: Brief = {
  subject: "Tallbo Sport",
  description: "Svenskt sportmärke",
  brief: "Du hjälper Tallbo med en lojalitetsapp för gymmedlemmar. Tallbo har 12 gym i Mellansverige. Demon hölls 20 okt.",
  next: { kind: "deadline", text: "Sara behöver en skriftlig offert senast 12 dec.", source: src("t2", "2026-11-03"), item: "3123456789abcdef" },
  watch: [
    { kind: "money", text: "Sara nämnde 15–25 kr per användare och månad.", source: src("t2", "2026-11-03"), item: "4123456789abcdef" },
    { kind: "plan", text: "Ni beslöt en pilot på två gym under våren, utan datum.", source: src("t1", "2026-09-15"), item: "5123456789abcdef" },
  ],
  meetings: ["t1", "t2", "m-live"],
  website: "tallbo.example",
  customerId: "c-tallbo",
};

const skv: Brief = {
  subject: "Skatteverket",
  description: "Momsregistrering",
  brief: "Ett ärende om momsregistrering för Lindgren Rådgivning.",
  next: { kind: "plan", text: "Handläggaren lovade besked inom sex veckor.", source: src("s1", "2026-10-20"), item: "6123456789abcdef" },
  watch: [],
  meetings: ["s1"],
  website: null,
  customerId: null,
};

const meeting = (id: string, date: string, label: string | null, decisions: string[], tasks: { text: string; owner: string | null; done: boolean | null }[], source: BriefSource["source"] = "import") => ({ id, date, source, label, decisions, tasks });

export const demoCards: CustomerCard[] = [
  {
    key: "c-tallbo",
    id: null,
    name: "Tallbo Sport",
    description: tallbo.description,
    line: tallbo.next,
    lastMet: "2026-11-28",
    logoAt: null,
    website: "tallbo.example",
    brief: tallbo,
    detail: {
      meetings: [
        meeting("m-live", "2026-11-28", "Offert och pilot", ["Piloten börjar med gymmet i Västerås"], [{ text: "Skicka offertutkast", owner: "Maja Lindgren", done: null }], "simonsays"),
        meeting("t2", "2026-11-03", null, [], [{ text: "Maja skickar offerten", owner: "Maja Lindgren", done: null }]),
        meeting("t1", "2026-09-15", null, ["Pilot på två gym under våren"], [{ text: "Maja bokar en demo", owner: "Maja Lindgren", done: true }]),
      ],
    },
  },
  {
    key: "s:skatteverket",
    id: null,
    name: "Skatteverket",
    description: skv.description,
    line: skv.next,
    lastMet: "2026-10-20",
    logoAt: null,
    website: null,
    brief: skv,
    detail: { meetings: [meeting("s1", "2026-10-20", "Samtal Skatteverket", [], [{ text: "Maja ringer och anger ärendenumret", owner: "Maja Lindgren", done: null }])] },
  },
  {
    key: "s:bergvik cykel",
    id: null,
    name: "Bergvik Cykel",
    description: bergvik.description,
    line: bergvik.next,
    lastMet: "2026-10-07",
    logoAt: null,
    website: null,
    brief: bergvik,
    detail: {
      meetings: [
        meeting("a4", "2026-10-07", null, [], [{ text: "Maja skickar en mall för lagerinventering", owner: "Maja Lindgren", done: null }]),
        meeting("a3", "2026-09-09", null, [], [{ text: "Johan räknar lagret till oktober", owner: "Johan Bergvik", done: null }]),
        meeting("a2", "2026-08-12", null, ["Höja priset på slangar och däck med 10 % från 1 september"], [{ text: "Maja tar fram en prislista", owner: "Maja Lindgren", done: true }]),
        meeting("a1", "2026-07-08", null, ["Maja är rådgivare från juli"], []),
      ],
    },
  },
  { key: "c-kvarn", id: null, name: "Kvarnbacken Bageri", description: null, line: null, lastMet: "2026-09-30", logoAt: null, website: "kvarnbacken.example", brief: null, detail: null },
];
