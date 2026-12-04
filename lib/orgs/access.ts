// "Vem ser vilka möten?" (Inställningar › Funktioner, 0100): one setting, derived from the org's
// kind and its tree switch, no column of its own. Pure.
// * alla: every member sees every non-private meeting (groups_enabled off).
// * grupper: each sees their group's meetings and the groups under it (groups_enabled on).
// * foretag: "Grupper och egen kalender (test)", a Företag (0050) with its tree on. The allow-list
//   only, and one way: a Företag never goes back to a förening (guests and the status page would
//   open again, no DPA yet). A Företag keeps its own tree switch: "alla" (off) or "foretag" (on).

export type OrgAccess = "alla" | "grupper" | "foretag";

export const ORG_ACCESS: readonly OrgAccess[] = ["alla", "grupper", "foretag"];

export const isOrgAccess = (v: unknown): v is OrgAccess => typeof v === "string" && (ORG_ACCESS as readonly string[]).includes(v);

interface AccessColumns {
  kind?: string | null;
  groups_enabled?: boolean | null;
}

/** The setting's value for an org. */
export function accessOf(org: AccessColumns): OrgAccess {
  if (!org.groups_enabled) return "alla";
  return org.kind === "foretag" ? "foretag" : "grupper";
}

/** The choices an admin may pick. A Företag: its tree off or on. Else "foretag" only for the allow-list. */
export function accessChoices(company: boolean, mayForetag: boolean): OrgAccess[] {
  if (company) return ["alla", "foretag"];
  return mayForetag ? ["alla", "grupper", "foretag"] : ["alla", "grupper"];
}

/**
 * A change that needs a confirm first: every one. Opening meetings ("alla") says what opens; a
 * narrower one (the tree on, a Företag) says who loses what (unplaced members, share links).
 */
export const accessNeedsConfirm = (from: OrgAccess, to: OrgAccess): boolean => from !== to;

/** The confirm a change shows. */
export type AccessConfirm = "toAlla" | "toGrupper" | "toForetag" | "toTree";

export function accessConfirm(company: boolean, to: OrgAccess): AccessConfirm {
  if (to === "alla") return "toAlla";
  if (company) return "toTree";
  return to === "foretag" ? "toForetag" : "toGrupper";
}
