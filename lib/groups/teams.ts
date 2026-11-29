// Teams, never group names (0062): a group is shown as its head's team ("Simons team"), the top
// group as the top of the tree. Pure; the words come from the caller (lib/i18n/messages).

import type { GroupRow } from "@/lib/foretag/tree";

/** "Simon Berg" → "Simons" (sv), "Jonas" → "Jonas", "Simon" → "Simon's" (en). The first name only. */
export function ownerOf(name: string, locale: string): string {
  const first = name.trim().split(/\s+/)[0] || name.trim();
  if (locale === "en") return /s$/i.test(first) ? `${first}'` : `${first}'s`;
  return /[sxz]$/i.test(first) ? first : `${first}s`;
}

export interface TeamWords {
  /** "{owner} team" with the owner's genitive filled in. */
  team: (owner: string) => string;
  /** The top group (no head). */
  top: string;
}

/** "Simon, Martin och Daniels" (sv) / "Simon, Martin and Daniel's" (en): a box's heads, first names, the last one in the genitive. */
export function ownersOf(names: string[], locale: string): string {
  const first = names.map((n) => n.trim().split(/\s+/)[0] || n.trim());
  if (first.length <= 1) return ownerOf(names[0] ?? "", locale);
  const parts = [...first.slice(0, -1), ownerOf(first[first.length - 1], locale)];
  return new Intl.ListFormat(locale === "en" ? "en" : "sv", { style: "long", type: "conjunction" }).format(parts);
}

/** The groups with `name` replaced by what people see. `heads`: person id → name. A box (0075) is named after all its heads. */
export function labelTeams<T extends GroupRow>(groups: T[], heads: Map<string, string>, words: TeamWords, locale: string): T[] {
  return groups.map((g) => {
    const ids = g.head_ids?.length ? g.head_ids : g.head_person_id ? [g.head_person_id] : [];
    // The first head (head_person_id) first, then the others oldest first.
    const ordered = g.head_person_id && ids.includes(g.head_person_id) ? [g.head_person_id, ...ids.filter((id) => id !== g.head_person_id)] : ids;
    const names = ordered.flatMap((id) => (heads.has(id) ? [heads.get(id)!] : []));
    return { ...g, name: names.length ? words.team(ownersOf(names, locale)) : !g.parent_group_id ? words.top : g.name };
  });
}
