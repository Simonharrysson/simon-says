import type { StoredSummary } from "../ai";

// A fictional meeting (no real content): Exempelföreningen's board, three people.

export const fixturePeople = [
  { id: "p-anna", name: "Anna Berg", role: "ordförande" },
  { id: "p-erik", name: "Erik Lund", role: "kassör" },
  { id: "p-sara", name: "Sara Holm", role: null },
];

export const fixtureSummary: StoredSummary = {
  v: 1,
  locale: "sv",
  title: "Styrelsemöte – budget 2027, vårens hackathon och ny lokal",
  gist: "Styrelsen beslutade om budgeten för 2027 och att hålla hackathon i mars; lokalfrågan är ännu öppen.",
  topics: [
    {
      name: "Budget 2027",
      minutes: 14,
      bullets: ["Intäkterna beräknas till 42 000 kr, mest medlemsavgifter.", "Erik föreslog en buffert på 5 000 kr.", "Sponsorintäkter räknas inte in förrän avtal finns."],
    },
    { name: "Hackathon i mars", minutes: 11, bullets: ["Datum 14–15 mars.", "Sara har kontakt med två möjliga sponsorer."] },
    { name: "Ny lokal", minutes: null, bullets: ["Nuvarande lokal sägs upp i juni.", "Två alternativ nämndes, inget valdes."] },
  ],
  decisions: ["Budgeten för 2027 antogs med 5 000 kr i buffert.", "Hackathon hålls 14–15 mars."],
  tasks: [
    { owner: "Erik", text: "Skicka den antagna budgeten till medlemmarna", due: "fredag" },
    { owner: "Anna", text: "Boka visning av lokalen på Storgatan", due: null },
    { owner: "Sara Holm", text: "Fråga sponsorerna om priser", due: "15 januari" },
    { owner: "ordförande", text: "Kalla till extra möte om lokalen", due: "nästa vecka" },
    { owner: null, text: "Ta fram en affisch för hackathonet", due: null },
  ],
  openQuestions: ["Ska föreningen betala för mat under hackathonet?"],
  talk: [
    { name: "Anna Berg", pct: 46 },
    { name: "Erik Lund", pct: 33 },
    { name: "Sara Holm", pct: 21 },
  ],
  durationSeconds: 2520,
  generatedAt: "2026-11-24T18:00:00.000Z",
};
