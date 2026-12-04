import { OFFERED_CATEGORIES, type EmailPrefs } from "@/lib/email/categories";

/**
 * Konto → Mejl's summary while closed: how many of the switches are on ("5 av 5 på").
 * "Stäng av alla mejl" makes it 0.
 */
export function mailSummary(prefs: EmailPrefs): { on: number; total: number } {
  const total = OFFERED_CATEGORIES.length;
  if (prefs.allOff) return { on: 0, total };
  return { on: OFFERED_CATEGORIES.filter((c) => !prefs.off.includes(c)).length, total };
}
