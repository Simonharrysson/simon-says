// A person's optional role in the org (Ordförande, Kassör, PR ...). Shown next to the name and
// used as the owner label when a meeting's format groups by role (spec G5).

const ROLE = /^[\p{L}\p{M}\p{N}' .&\/-]{1,40}$/u;
export const ROLE_MAX_WORDS = 4;

export interface RolePerson {
  id: string;
  name: string;
  role?: string | null;
}

/** The cleaned role (NFC, single spaces, trimmed), or null when empty or not a role. "" clears. */
export function validRole(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (/[\n\r:]/.test(raw)) return null;
  const role = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!role || !ROLE.test(role) || !/\p{L}/u.test(role)) return null;
  if (role.split(" ").length > ROLE_MAX_WORDS) return null;
  return role;
}

/** The role when grouping by role and the person has one, else the name, else the raw owner text. */
export function ownerLabel(
  person: { name: string; role?: string | null } | null,
  ownerText: string,
  groupBy: "role" | "person",
): string {
  if (!person) return ownerText;
  if (groupBy === "role" && person.role) return person.role;
  return person.name;
}

const norm = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("sv");

/**
 * "kassören" -> "kassör", "ordföranden" -> "ordförande", "sekreteraren" -> "sekreterare",
 * "PR-ansvarige" -> "PR-ansvarig" (an adjective role's definite form). Both sides of a match are
 * stemmed, so a base form ending in -e ("ordförande") still matches itself.
 */
function stems(word: string): string[] {
  const out = new Set([word]);
  for (const suffix of ["en", "n", "et", "e"]) {
    if (word.length > suffix.length + 2 && word.endsWith(suffix)) out.add(word.slice(0, -suffix.length));
  }
  return [...out];
}

/** Who "Anna", "Anna Berg" or "kassören" means: full name, then a unique first name, then a unique role. */
export function resolveOwner(ownerText: string, people: RolePerson[]): RolePerson | null {
  const text = norm(ownerText);
  if (!text) return null;
  const byName = people.filter((p) => norm(p.name) === text);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) return null;
  const byFirst = people.filter((p) => norm(p.name).split(" ")[0] === text);
  if (byFirst.length === 1) return byFirst[0];
  if (byFirst.length > 1) return null;
  const wanted = stems(text);
  const byRole = people.filter((p) => {
    if (!p.role) return false;
    const role = norm(p.role);
    const roleStems = stems(role);
    return wanted.some((w) => w === role || roleStems.includes(w));
  });
  return byRole.length === 1 ? byRole[0] : null;
}

/**
 * What joins the owners of a shared task: "och", "and", ",". Never "eller"/"or", nor "/" (as often
 * "either" as "both"). A comma is always a list: "Nils, kassören" is Nils and the Kassör.
 */
const OWNER_JOIN = /\s*,\s*|\s+(?:och|and)\s+/i;
/** Inside one owner: "&" and "+" join names too, but a role may hold them ("PR & Event"). */
const PART_JOIN = /\s*[&+]\s*/;

/** One owner of a shared text: a name or role whole, else its "&"/"+" pieces; two readings: nobody. */
function ownersOfPart(part: string, people: RolePerson[]): RolePerson[] {
  const whole = part.trim() ? resolveOwner(part, people) : null;
  const pieces = part.split(PART_JOIN);
  if (pieces.length < 2) return whole ? [whole] : [];
  const named = pieces.map((p) => (p.trim() ? resolveOwner(p, people) : null)).filter((p): p is RolePerson => p !== null);
  // "PR & Event" is a role and "Event" another's: which one is meant is not certain, so nobody
  // (as a name that fits two people). Also stops a person titled "Nils & Karin" taking it alone.
  if (whole) return named.length ? [] : [whole];
  return named;
}

/**
 * Could `text` mean anyone in the list, by full name, first name or (stemmed) role, however many?
 * resolveOwner's three matches without its "only one" rule.
 */
export function namesAnyone(text: string, people: RolePerson[]): boolean {
  const t = norm(text);
  if (!t) return false;
  const wanted = stems(t);
  return people.some((p) => {
    const name = norm(p.name);
    if (name === t || name.split(" ")[0] === t) return true;
    if (!p.role) return false;
    const role = norm(p.role);
    return wanted.some((w) => w === role || stems(role).includes(w));
  });
}

/** No part (nor "&"/"+" piece) of a joined text could mean anyone: then it may be one role or name whole. */
const partsNameNobody = (parts: string[], people: RolePerson[]) =>
  parts.every((part) => part.split(PART_JOIN).every((piece) => !namesAnyone(piece, people)));

/** The one person whose full name or role is exactly `text` (case and spaces aside), else null. */
function exactlyNamed(text: string, people: RolePerson[]): RolePerson | null {
  const t = norm(text);
  const hit = people.filter((p) => norm(p.name) === t || (p.role ? norm(p.role) === t : false));
  return hit.length === 1 ? hit[0] : null;
}

/** Does the owner text join names ("och", "and", ",", "&", "+")? */
export const joinsOwners = (text: string) => OWNER_JOIN.test(text.normalize("NFC")) || PART_JOIN.test(text);

/**
 * Every person an owner text names: "Anna Berg och Olle" → Anna and Olle. Text without "och"/"and"/
 * "," is one owner as before (resolveOwner), except that "&"/"+" may join names. Text with them is
 * matched whole only when it is exactly one person's role or full name and no part could mean
 * anyone at all, not even ambiguously ("Kultur och fritid"), so a person titled after the joined text ("Nils Ek och Karin") never takes
 * the task (security review L1). Each part is resolved exactly as resolveOwner does (full name,
 * unique first name, unique role); a part that names nobody, several people, or reads two ways adds
 * nobody. No partial or fuzzy names. Each person once.
 */
export function resolveOwners(ownerText: string, people: RolePerson[]): RolePerson[] {
  const parts = ownerText.normalize("NFC").split(OWNER_JOIN);
  const out = new Map<string, RolePerson>();
  for (const part of parts) {
    for (const p of ownersOfPart(part, people)) if (!out.has(p.id)) out.set(p.id, p);
  }
  if (parts.length > 1 && !out.size && partsNameNobody(parts, people)) {
    const whole = exactlyNamed(ownerText, people);
    if (whole) return [whole];
  }
  return [...out.values()];
}

/**
 * The ONE person an owner text names, for what holds a single owner (owner_person_id, a Företag
 * handoff, the AI summary mail's groups); null for a shared text ("Nils Ek och Karin", "Nils &
 * Karin"), whoever is named or titled like it. A role with "och" that is the whole text ("Kultur och
 * fritid") is still its holder, as in resolveOwners.
 */
export function soleOwner(ownerText: string, people: RolePerson[]): RolePerson | null {
  const parts = ownerText.normalize("NFC").split(OWNER_JOIN);
  if (parts.length > 1) return partsNameNobody(parts, people) ? exactlyNamed(ownerText, people) : null;
  const pieces = ownerText.split(PART_JOIN);
  if (pieces.length > 1 && pieces.some((p) => namesAnyone(p, people))) return null;
  return resolveOwner(ownerText, people);
}
