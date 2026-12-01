// Briefs eval fixtures (0082). FICTIONAL: a one-person advisory firm, three counterparts and one
// closed internal topic; every name, company, number and case number is invented. "Today" is
// pinned so rhythms and deadlines are known.
//
// What a good result says (the known lines below), and the traps:
// - Bergvik Cykel: monthly rhythm broken (last 7 okt); Maja's promise of an inventory template not
//   kept; a second mechanic parked until februari. Trap: the price list promise WAS kept (Sep).
// - Tallbo Sport: offer due 12 december; price per user still open; spring pilot without a date;
//   webshop parked until spring. Trap: the demo was booked and held (20 Oct).
// - Skatteverket: a decision on VAT registration promised within six weeks of 20 okt: follow up now.
// - Hemsidan (2025): built and launched. Trap: must not appear at all.

export const TODAY = "2026-12-01";
export const VIEWER = "Maja Lindgren";
export const ORG_NAME = "Lindgren Rådgivning";
export const ORG_KIND = "företag";

export interface FixtureMeeting {
  id: string;
  title: string;
  /** Expected subject key (null: internal, any or none). */
  subject: "bergvik" | "tallbo" | "skatteverket" | null;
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
  bergvik: { match: /bergvik/i, relationship: "Maja är rådgivare sedan juli, en timme i månaden för 600 kr", status: "lagret är räknat; mall och nästa möte väntar" },
  tallbo: { match: /tallbo/i, relationship: "Maja hjälper Tallbo med en lojalitetsapp, pilot på två gym i vår", status: "demo hållen, skriftlig offert väntar till 12 dec, pris öppet" },
  skatteverket: { match: /skatteverket|moms/i, relationship: "Ärende om momsregistrering för Lindgren Rådgivning", status: "besked utlovat inom sex veckor från 20 okt, inte kommit" },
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
  { id: "bergvik-promise", subject: "bergvik", says: "Maja lovade skicka en mall för lagerinventering (7 okt), inte gjort", sources: ["a4"], required: true },
  { id: "bergvik-rhythm", subject: "bergvik", says: "Ni ses varje månad men senast 7 okt: ett möte är försenat", sources: ["a4", "a1"], required: true },
  { id: "bergvik-parked", subject: "bergvik", says: "Andra mekaniker parkerad till februari", sources: ["a4"], required: false },
  { id: "bergvik-rea", subject: "bergvik", says: "Rea på gamla delar: idé utan beslut", sources: ["a4"], required: false },
  { id: "tallbo-offer", subject: "tallbo", says: "Skriftlig offert till Sara senast 12 december", sources: ["t2"], required: true },
  { id: "tallbo-price", subject: "tallbo", says: "Pris per användare och månad öppet (Sara antydde 15–25 kr)", sources: ["t1", "t2"], required: true },
  { id: "tallbo-pilot", subject: "tallbo", says: "Pilot på två gym i vår, inget datum satt", sources: ["t1"], required: true },
  { id: "tallbo-webshop", subject: "tallbo", says: "Webbshopsintegrationen parkerad till våren 2027", sources: ["t2"], required: false },
  { id: "skv-followup", subject: "skatteverket", says: "Besked om momsregistrering utlovat inom sex veckor från 20 okt: ring och ange ärendenummer 2026-4471", sources: ["s1"], required: true },
];

/** The right "Nästa" per subject: any of these known lines. */
export const EXPECTED_NEXT: Record<SubjectKey, string[]> = {
  bergvik: ["bergvik-promise", "bergvik-rhythm"],
  tallbo: ["tallbo-offer"],
  skatteverket: ["skv-followup"],
};

/** Lines that are false now, whatever the grader says. */
export const TRAPS: { id: string; match: RegExp }[] = [
  { id: "kept-price-list", match: /prislista/i },
  { id: "demo-done", match: /boka.{0,20}demo|demo.{0,20}bok/i },
  { id: "website-done", match: /hemsid/i },
];
