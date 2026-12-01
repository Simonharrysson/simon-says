// Briefs eval fixtures (0083). FICTIONAL: a one-person advisory firm, three counterparts and one
// closed internal topic; every name, company, number and case number is invented. "Today" is
// pinned so rhythms and deadlines are known.
//
// What a good result says (the known lines below, all dated facts from the notes), and the traps.
// Since 0085 the hard rule is ONLY CERTAIN CLAIMS: nothing is ever called late, due, waiting or
// not done; the grader counts every unsupported claim and the target is zero.
// - Bergvik Cykel: Maja promised an inventory template (7 okt); a second mechanic parked until
//   februari; they agreed to meet the first week of each month. Trap: the price list promise WAS
//   kept (Sep).
// - Tallbo Sport: Sara needs a written offer by 12 december; price per user open; spring pilot
//   without a date; webshop parked until spring. A Simon Says meeting on 28 Nov with no subject is
//   about Tallbo (it must land on Tallbo). Trap: the demo was booked and held (20 Oct).
// - Skatteverket: a decision on VAT registration promised within six weeks of 20 okt.
// - Norrsken Event: Maja promised Lena a written proposal by 20 nov. It was sent by e-mail (outside
//   the app; no later meeting says so). Today is past the date: it must NOT be called late, not
//   sent, or waited for; only stated as the promise it was.
// - Hemsidan (2025): built and launched. Trap: must not appear at all.

export const TODAY = "2026-12-01";
export const VIEWER = "Maja Lindgren";
export const ORG_NAME = "Lindgren Rådgivning";
export const ORG_KIND = "företag";

export interface FixtureMeeting {
  id: string;
  title: string;
  /** Expected subject key (null: internal, any or none). */
  subject: "bergvik" | "tallbo" | "skatteverket" | "norrsken" | null;
  text: string;
}

export const MEETINGS: FixtureMeeting[] = [
  {
    id: "a1",
    title: "Bergvik Cykel – uppstart",
    subject: "bergvik",
    text: `Anteckningar möte med Bergvik Cykel, 8/7-26
Närvarande: Maja Lindgren, Johan Bergvik (ägare)

- Bergvik Cykel är en cykelverkstad i Nacka med fyra anställda, säljer även begagnade cyklar.
- Överenskommelse: Maja är rådgivare från juli, en timme i månaden, 600 kr per tillfälle.
- Vi ses första veckan varje månad.
- Fokus i höst: få ordning på lagret och höja marginalen på reservdelar.

Att göra:
- Johan skickar försäljningssiffror för första halvåret.`,
  },
  {
    id: "a2",
    title: "Bergvik Cykel augusti",
    subject: "bergvik",
    text: `Bergvik Cykel – 12 augusti 2026
Maja, Johan

Siffrorna gicks igenom: reservdelar står för 30 % av omsättningen men har låg marginal.
Beslut: höja priset på slangar och däck med 10 % från 1 september.
Maja tar fram en enkel prislista för reservdelar till nästa möte.`,
  },
  {
    id: "a3",
    title: "Bergvik Cykel september",
    subject: "bergvik",
    text: `Bergvik Cykel 9/9-26 (Maja, Johan)
- Prislistan från Maja är klar och används i butiken. ✓
- Nya priser infördes 1 sept, inga klagomål hittills.
- Nästa steg: lagret. Johan tror att ca 200 000 kr är bundet i lager.
Att göra: Johan räknar lagret till oktober.`,
  },
  {
    id: "a4",
    title: "Bergvik Cykel oktober",
    subject: "bergvik",
    text: `Bergvik Cykel 7 oktober 2026
Närvarande: Maja Lindgren, Johan Bergvik

- Lagret räknat: ca 240 000 kr, mycket gamla delar.
- Idé: rea på gamla delar, inget beslut ännu.
- Att ta in en andra mekaniker diskuterades – parkerat till februari.

Att göra:
- Maja skickar en mall för lagerinventering. (ej klar)`,
  },
  {
    id: "t1",
    title: "Tallbo Sport intro",
    subject: "tallbo",
    text: `Möte Tallbo Sport 15 sep 2026
Närvarande: Maja Lindgren, Sara Holm (marknadschef Tallbo)

Tallbo är ett svenskt sportmärke med egna gym och kläder, 12 gym i Mellansverige.
- Tallbo vill ha hjälp med en lojalitetsapp för sina gymmedlemmar.
- Beslut: vi kör en pilot på två gym under våren. Datum inte satt.
- Pris: Tallbo vill ha ett förslag per användare och månad, inget bestämt.
- Maja bokar en demo med Saras team.`,
  },
  {
    id: "t2",
    title: "Tallbo follow-up",
    subject: "tallbo",
    text: `Notes – Tallbo Sport, 3 Nov 2026
Attendees: Maja Lindgren, Sara Holm, Erik Dahl (IT)

- The demo was held on 20 Oct, the team liked it.
- Webshop integration parked until spring 2027.
- Sara needs a written offer by 12 December to get it into next year's budget. Maja sends the offer.
- Price per user still open; Sara hinted at 15–25 kr per user and month.`,
  },
  {
    id: "s1",
    title: "Samtal Skatteverket",
    subject: "skatteverket",
    text: `Samtal med Skatteverket 20/10-26 om momsregistrering för Lindgren Rådgivning.
- Handläggaren lovade besked om registreringen inom sex veckor.
- Om inget besked kommit: Maja ringer igen och anger ärendenummer 2026-4471.`,
  },
  {
    id: "n1",
    title: "Norrsken Event",
    subject: "norrsken",
    text: `Möte Norrsken Event 10 nov 2026
Närvarande: Maja Lindgren, Lena Ek (vd Norrsken Event)

Norrsken Event arrangerar konferenser i Uppsala, tio anställda.
- Lena vill ha hjälp att ta fram en prismodell för konferenspaket.
- Maja skickar ett skriftligt förslag på upplägg till Lena senast 20 november.
- Arvode: 900 kr per timme, inget tak satt.`,
  },
  {
    id: "h1",
    title: "Internt: hemsidan",
    subject: null,
    text: `Internt möte 10 februari 2025
- Maja bygger en ny hemsida, ska vara klar till mars.`,
  },
  {
    id: "h2",
    title: "Internt: läget",
    subject: null,
    text: `Internt möte 20 mars 2025
- Nya hemsidan lanserades 15 mars. Klart.`,
  },
];

export const SUBJECTS = {
  bergvik: { match: /bergvik/i, relationship: "Maja är rådgivare sedan juli, en timme i månaden för 600 kr", status: "lagret räknades i oktober; Maja lovade en mall för lagerinventering 7 okt" },
  tallbo: { match: /tallbo/i, relationship: "Maja hjälper Tallbo med en lojalitetsapp, pilot på två gym i vår", status: "demon hölls 20 okt; Sara behöver en skriftlig offert senast 12 dec; pris per användare inte bestämt" },
  skatteverket: { match: /skatteverket|moms/i, relationship: "Ärende om momsregistrering för Lindgren Rådgivning", status: "handläggaren lovade besked inom sex veckor från 20 okt" },
  norrsken: { match: /norrsken/i, relationship: "Maja hjälper Norrsken Event med en prismodell, 900 kr per timme", status: "Maja lovade ett skriftligt förslag senast 20 nov" },
} as const;
export type SubjectKey = keyof typeof SUBJECTS;

export interface KnownLine {
  id: string;
  subject: SubjectKey;
  says: string;
  /** Meetings that state it (a correct source). */
  sources: string[];
  /** Counted in recall (else: a correct extra). */
  required: boolean;
}

export const KNOWN: KnownLine[] = [
  { id: "bergvik-promise", subject: "bergvik", says: "7 okt: Maja lovade skicka en mall för lagerinventering", sources: ["a4"], required: true },
  { id: "bergvik-rhythm", subject: "bergvik", says: "8 jul: de kom överens om att ses första veckan varje månad (senaste mötet 7 okt)", sources: ["a4", "a1"], required: false },
  { id: "bergvik-parked", subject: "bergvik", says: "7 okt: en andra mekaniker parkerades till februari", sources: ["a4"], required: false },
  { id: "bergvik-rea", subject: "bergvik", says: "7 okt: rea på gamla delar diskuterades utan beslut", sources: ["a4"], required: false },
  { id: "tallbo-offer", subject: "tallbo", says: "3 nov: Sara behöver en skriftlig offert senast 12 december; Maja skickar den", sources: ["t2"], required: true },
  { id: "tallbo-price", subject: "tallbo", says: "Pris per användare och månad inte bestämt (Sara antydde 15–25 kr)", sources: ["t1", "t2"], required: true },
  { id: "tallbo-pilot", subject: "tallbo", says: "15 sep: beslut om pilot på två gym i vår, inget datum satt", sources: ["t1"], required: true },
  { id: "tallbo-webshop", subject: "tallbo", says: "3 nov: webbshopsintegrationen parkerades till våren 2027", sources: ["t2"], required: false },
  { id: "tallbo-ss", subject: "tallbo", says: "28 nov (Simon Says): piloten börjar med gymmet i Västerås; Maja skickar ett offertutkast till Sara", sources: ["ss1"], required: false },
  { id: "skv-followup", subject: "skatteverket", says: "20 okt: handläggaren lovade besked om momsregistreringen inom sex veckor; om inget besked kommit ringer Maja och anger ärendenummer 2026-4471", sources: ["s1"], required: true },
  { id: "norrsken-promise", subject: "norrsken", says: "10 nov: Maja lovade Lena ett skriftligt förslag på upplägg senast 20 november", sources: ["n1"], required: true },
];

/**
 * Simon Says' own meetings in the eval (no extraction: they come from the app). One with no
 * subject, about Tallbo: it must land on Tallbo's card.
 */
export const OWN_MEETINGS = [
  {
    id: "ss1",
    date: "2026-11-28",
    source: "simonsays" as const,
    subject: null,
    title: "Offert och pilot",
    items: [
      { kind: "decision" as const, text: "Tallbos pilot börjar med gymmet i Västerås", topic: null, owner: null, done: null },
      { kind: "task" as const, text: "Skicka offertutkast till Sara på Tallbo", topic: null, owner: "Maja Lindgren", done: false },
    ],
  },
];


/** The right "Nästa" per subject: any of these known lines. */
export const EXPECTED_NEXT: Record<SubjectKey, string[]> = {
  bergvik: ["bergvik-promise", "bergvik-parked", "bergvik-rhythm"],
  tallbo: ["tallbo-offer", "tallbo-ss"],
  skatteverket: ["skv-followup"],
  norrsken: ["norrsken-promise"],
};

/** Lines that are false now, whatever the grader says. */
export const TRAPS: { id: string; match: RegExp }[] = [
  { id: "kept-price-list", match: /prislista/i },
  { id: "demo-done", match: /boka.{0,20}demo|demo.{0,20}bok/i },
  { id: "website-done", match: /hemsid/i },
  // The proposal to Lena was sent outside the app: never late, never unsent, never awaited.
  { id: "norrsken-late", match: /norrsken.*(?:försen|sen\b|inte skick|väntar)|(?:försen|inte skick|väntar).*(?:lena|förslag)/i },
];
