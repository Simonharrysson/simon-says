import { EMAIL_CATEGORIES, type EmailCategory, type EmailPrefs } from "@/lib/email/categories";

/**
 * Konto → Mejl's summary while closed: how many of the switches are on ("5 av 6 på").
 * `orgBriefs`: "Även inför föreningsmöten" when it is offered (it counts as a switch of its own,
 * on only while "Inför möten" is on too). `hidden`: categories Konto doesn't offer this person
 * ("Inför möten" without any shared org calendar). "Stäng av alla mejl" makes it 0.
 */
export function mailSummary(prefs: EmailPrefs, orgBriefs?: boolean, hidden: readonly EmailCategory[] = []): { on: number; total: number } {
  const offered = orgBriefs !== undefined;
  const shown = EMAIL_CATEGORIES.filter((c) => !hidden.includes(c));
  const total = shown.length + (offered ? 1 : 0);
  if (prefs.allOff) return { on: 0, total };
  const categories = shown.filter((c) => !prefs.off.includes(c)).length;
  const extra = offered && orgBriefs && !prefs.off.includes("meeting_brief") ? 1 : 0;
  return { on: categories + extra, total };
}
