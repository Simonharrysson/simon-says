import type { SubjectDetail } from "@/lib/history/briefs-input";
import type { Brief, BriefLine } from "@/lib/history/types";
import { normName } from "./match";

// The Kunder grid (0085): one card per customer, whether the viewer knows them from calendar
// meetings (a `contexts` row with a domain), from the briefs (imports and Simon Says meetings),
// or both. Pure: the page reads the rows as the viewer and passes them in.

export interface CustomerRecord {
  id: string;
  name: string;
  domain: string | null;
  website: string | null;
  logo_at: string | null;
}

export interface CustomerCard {
  /** Stable React key and FLIP id: the customer id, else "s:" + the subject's name. */
  key: string;
  /** The customer record, when there is one (the org has Kunder). */
  id: string | null;
  name: string;
  description: string | null;
  /** The ONE line on the card: a dated fact from the notes. */
  line: BriefLine | null;
  /** YYYY-MM-DD: the latest meeting with them the viewer can see. */
  lastMet: string | null;
  logoAt: string | null;
  website: string | null;
  brief: Brief | null;
  detail: SubjectDetail | null;
}

/**
 * Customers and briefs → cards, newest meeting first (then by name). A brief joins the customer it
 * was linked to (its stored id); a brief with no customer the viewer reads is a card of its own. Meetings: { customer id, YYYY-MM-DD } the viewer sees.
 */
export function customerCards(input: {
  customers: CustomerRecord[];
  meetings: { contextId: string; date: string }[];
  briefs: Brief[];
  details: SubjectDetail[];
}): CustomerCard[] {
  const last = new Map<string, string>();
  for (const m of input.meetings) if (!last.has(m.contextId) || m.date > last.get(m.contextId)!) last.set(m.contextId, m.date);
  const cards = new Map<string, CustomerCard>();
  for (const c of input.customers) {
    cards.set(c.id, { key: c.id, id: c.id, name: c.name, description: null, line: null, lastMet: last.get(c.id) ?? null, logoAt: c.logo_at, website: c.website ?? c.domain, brief: null, detail: null });
  }
  input.briefs.forEach((b, i) => {
    const detail = input.details[i] ?? null;
    const met = detail?.meetings[0]?.date ?? null;
    // Only the customer it was linked to when it was built (never a guess by name here: an admin's
    // "Inte denna kund" must hold, and a customer the viewer can't read is simply not there).
    const c = b.customerId ? input.customers.find((x) => x.id === b.customerId) : undefined;
    const card = c ? cards.get(c.id)! : undefined;
    if (card && !card.brief) {
      card.description = b.description;
      card.line = b.next;
      card.brief = b;
      card.detail = detail;
      if (met && (!card.lastMet || met > card.lastMet)) card.lastMet = met;
      card.website ??= b.website ?? null;
      return;
    }
    const key = `s:${normName(b.subject)}`;
    if (cards.has(key)) return;
    cards.set(key, { key, id: null, name: b.subject, description: b.description, line: b.next, lastMet: met, logoAt: null, website: b.website ?? null, brief: b, detail });
  });
  return [...cards.values()].sort((a, b) => (b.lastMet ?? "").localeCompare(a.lastMet ?? "") || a.name.localeCompare(b.name, "sv"));
}
