// Organisationer: what an org uses, as switches, and the defaults ("presets") a kind starts with.
// Pure. One shared place: the Kom igång guide reads it (which steps, which words), and the
// organisationer work (menu, routes, module switches) owns its meaning. `presetFor` is the single
// entry point; change a preset here, not at a call site.

export type OrgPreset = "forening" | "foretag" | "annat";

export const ORG_PRESETS: readonly OrgPreset[] = ["forening", "foretag", "annat"];

export interface OrgModules {
  /** People in a tree (who reports to whom; groups see their own meetings). */
  tree: boolean;
  /** Customers found from calendar guests. */
  customers: boolean;
  /** Stadgar and the old meeting notes' format (formats, the årsmöte's agenda). */
  stadgar: boolean;
  /** Guests invited by e-mail before a meeting. */
  guestInvites: boolean;
  /** The public status page. */
  statusPage: boolean;
}

const FORENING: OrgModules = { tree: false, customers: false, stadgar: true, guestInvites: true, statusPage: true };
const FORETAG: OrgModules = { tree: true, customers: false, stadgar: false, guestInvites: false, statusPage: false };
const ANNAT: OrgModules = { tree: true, customers: false, stadgar: false, guestInvites: true, statusPage: false };

export const isOrgPreset = (v: unknown): v is OrgPreset => typeof v === "string" && (ORG_PRESETS as readonly string[]).includes(v);

/** The modules a preset turns on by default. */
export function presetFor(preset: OrgPreset): OrgModules {
  return { ...(preset === "foretag" ? FORETAG : preset === "annat" ? ANNAT : FORENING) };
}

/** The preset an org starts from before anyone chose one: its stored kind (orgs.kind, 0045). */
export const presetOfKind = (kind: string | null | undefined): OrgPreset => (kind === "foretag" ? "foretag" : "forening");
