// "Vem ser vilka möten?" (Inställningar › Funktioner, 0098): one setting, derived from the org's
// kind and its tree switch, no column of its own. Pure.
// * alla: every member sees every non-private meeting (groups_enabled off).
// * grupper: each sees their group's meetings and the groups under it (groups_enabled on).
// * foretag: "Grupper och egen kalender (test)", a Företag (0050). The allow-list only, and one way.

export type OrgAccess = "alla" | "grupper" | "foretag";

export const ORG_ACCESS: readonly OrgAccess[] = ["alla", "grupper", "foretag"];

export const isOrgAccess = (v: unknown): v is OrgAccess => typeof v === "string" && (ORG_ACCESS as readonly string[]).includes(v);

/** The setting's value for an org (a Företag is "foretag" whatever its tree switch says). */
export function accessOf(org: { kind?: string | null; groups_enabled?: boolean | null }): OrgAccess {
  if (org.kind === "foretag") return "foretag";
  return org.groups_enabled ? "grupper" : "alla";
}

/**
 * The choices an admin may pick from `current`. A Företag stays one (back would open guests and
 * the status page again, no DPA yet): it has no other choice. "foretag" only for the allow-list.
 */
export function accessChoices(current: OrgAccess, mayForetag: boolean): OrgAccess[] {
  if (current === "foretag") return ["foretag"];
  return mayForetag ? ["alla", "grupper", "foretag"] : ["alla", "grupper"];
}

/** A change that needs a confirm first: one that opens meetings, or one that can't be undone. */
export const accessNeedsConfirm = (from: OrgAccess, to: OrgAccess): boolean => from !== to && (to === "alla" || to === "foretag");
