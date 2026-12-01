import { customerName } from "@/lib/foretag/customers";

// Kunder, one concept (0085): a customer is a `contexts` row, whether it came from a calendar
// guest's domain (0050) or from a subject in the briefs (imports and Simon Says meetings). Pure.
// Two names are the same customer when they are equal after normalising (case, punctuation,
// company forms like "AB"), or when one is the other plus more words ("Revelo" and "Revelo
// Cyklar"), or when a name is the one a domain gives ("revelo.se" → "Revelo").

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

/** Equal, or one is the other plus whole words after it (the shorter at least 3 letters). */
export function sameName(a: string, b: string): boolean {
  const x = normName(a);
  const y = normName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 3 && long.startsWith(`${short} `);
}

export interface CustomerRef {
  id: string;
  name: string;
  domain?: string | null;
  website?: string | null;
}

/** Is `name` this customer (by its name, or the name its domain or website gives)? */
export function isCustomer(name: string, c: CustomerRef): boolean {
  if (sameName(name, c.name)) return true;
  return [c.domain, c.website].some((d) => Boolean(d) && sameName(name, customerName(d!)));
}

/** The best customer for a name: an exact name first, then a domain's name, then a longer or shorter form. */
export function findCustomer<T extends CustomerRef>(name: string, customers: T[]): T | null {
  const n = normName(name);
  return (
    customers.find((c) => normName(c.name) === n) ??
    customers.find((c) => [c.domain, c.website].some((d) => Boolean(d) && normName(customerName(d!)) === n)) ??
    customers.find((c) => isCustomer(name, c)) ??
    null
  );
}

/** Two letters for the monogram: "Revelo Cyklar" → "RC", "Casall" → "CA", "3M" → "3M". */
export function monogram(name: string): string {
  const w = normName(name).split(" ").filter(Boolean);
  if (!w.length) return "?";
  const pick = w.length > 1 ? `${[...w[0]][0]}${[...w[1]][0]}` : [...w[0]].slice(0, 2).join("");
  return pick.toLocaleUpperCase("sv");
}

/** A calm tint for the monogram, stable per name: one of a few neutral hues (an index 0–5). */
export function monogramTone(name: string): number {
  let h = 0;
  for (const ch of normName(name)) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return h % 6;
}
