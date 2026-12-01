import { customerName } from "@/lib/foretag/customers";

// Kunder, one concept (0086): a customer is a `contexts` row, whether it came from a calendar
// guest's domain (0050) or from a subject in the briefs (imports and Simon Says meetings). Pure.
// Two names are the same customer only when they are equal after normalising (case,
// punctuation, a company form like "AB"), or when a name is exactly the one a domain gives
// ("revelo.se" → "Revelo"). Never a prefix or a fuzzy match: a wrong link shows one customer's
// notes on another's card. The briefs already group "Revelo Cyklar" and "Revelo" into one subject.

const FORMS = new Set(["ab", "aktiebolag", "hb", "kb", "ek", "för", "ekonomisk", "förening", "ltd", "limited", "inc", "llc", "gmbh", "as", "asa", "oy", "aps", "bv", "sa", "plc", "co"]);

/** "Revelo Cyklar AB" → "revelo cyklar". */
export function normName(name: string): string {
  return name
    .normalize("NFC")
    .toLocaleLowerCase("sv")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter((w, i, all) => w && !(i > 0 && FORMS.has(w) && i === all.length - 1))
    .join(" ");
}

/** The same name after normalising (case, punctuation, a trailing company form). Never a prefix or a fuzzy match. */
export function sameName(a: string, b: string): boolean {
  const x = normName(a);
  return Boolean(x) && x === normName(b);
}

export interface CustomerRef {
  id: string;
  name: string;
  domain?: string | null;
  website?: string | null;
}

/** Is `name` this customer: exactly its name, or exactly the name its domain or website gives? */
export function isCustomer(name: string, c: CustomerRef): boolean {
  if (sameName(name, c.name)) return true;
  return [c.domain, c.website].some((d) => Boolean(d) && sameName(name, customerName(d!)));
}

/** The customer for a name: the exact name first, then the exact name a domain gives. */
export function findCustomer<T extends CustomerRef>(name: string, customers: T[]): T | null {
  return customers.find((c) => sameName(name, c.name)) ?? customers.find((c) => isCustomer(name, c)) ?? null;
}

/** Two letters for the monogram: "Revelo Cyklar" → "RC", "Casall" → "CA", "3M" → "3M". */
export function monogram(name: string): string {
  const w = normName(name).split(" ").filter(Boolean);
  if (!w.length) return "?";
  const pick = w.length > 1 ? `${[...w[0]][0]}${[...w[1]][0]}` : [...w[0]].slice(0, 2).join("");
  return pick.toLocaleUpperCase("sv");
}
