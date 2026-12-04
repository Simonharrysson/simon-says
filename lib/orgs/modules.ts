// Organisationer: what an org uses, as switches, and the defaults ("presets") a kind starts with.
// Pure. One shared place: the Kom igång guide reads it (which steps, which words), and the
// organisationer work (menu, routes, module switches) owns its meaning. `presetFor` is the single
// entry point for defaults; `orgModules` is what an org actually has (its stored switches, 0072).
//
// Every org has the förening's features as its base; the kind only picks these defaults (the UI has
// one set of words for every organisation, PR E). Where each switch lives (supabase/migrations/0072_org_modules.sql):
// tree = orgs.groups_enabled, customers = orgs.customers_enabled, stadgar = orgs.stadgar_enabled
// (a förening only), guestInvites = orgs.invite_attendees (a förening only: no guests in a Företag
// until a DPA exists, enforced in SQL, 0067), statusPage = orgs.show_on_status (a förening only).

export type OrgPreset = "forening" | "foretag" | "annat";

export const ORG_PRESETS: readonly OrgPreset[] = ["forening", "foretag", "annat"];

export interface OrgModules {
  /** People in a tree (who reports to whom; groups see their own meetings). */
  tree: boolean;
  /** Customers found from calendar guests. */
  customers: boolean;
  /** Stadgar and the old meeting notes' format (formats, the årsmöte's agenda). A förening only. */
  stadgar: boolean;
  /** Guests invited by e-mail after a meeting (the growth loop, 0067). A förening only. */
  guestInvites: boolean;
  /** The org's name on the public status page. A förening only. */
  statusPage: boolean;
}

export type OrgModuleId = keyof OrgModules;

const FORENING: OrgModules = { tree: false, customers: false, stadgar: true, guestInvites: true, statusPage: true };
// A company or "annat": the tree on (privacy first), no stadgar, no guests, not on the status page.
const FORETAG: OrgModules = { tree: true, customers: false, stadgar: false, guestInvites: false, statusPage: false };
const ANNAT: OrgModules = { tree: true, customers: false, stadgar: false, guestInvites: false, statusPage: false };

export const isOrgPreset = (v: unknown): v is OrgPreset => typeof v === "string" && (ORG_PRESETS as readonly string[]).includes(v);

/** The modules a preset turns on by default. */
export function presetFor(preset: OrgPreset): OrgModules {
  return { ...(preset === "foretag" ? FORETAG : preset === "annat" ? ANNAT : FORENING) };
}

/** The preset an org starts from before anyone chose one: its stored kind (orgs.kind, 0045/0072). */
export const presetOfKind = (kind: string | null | undefined): OrgPreset => (kind === "foretag" ? "foretag" : kind === "annat" ? "annat" : "forening");

/**
 * The switches an admin may flip for an org of this kind (Inställningar › Funktioner). Kunder is
 * not one: the org page is about meetings (PR E). Its column and data stay; nothing shows them.
 * The tree is not a switch either: it is "Vem ser vilka möten?" (lib/orgs/access.ts, 0098).
 */
export function switchableModules(kind: string | null | undefined): OrgModuleId[] {
  return presetOfKind(kind) === "forening" ? ["stadgar"] : [];
}

/** The columns `orgModules` reads (any may be absent on an older row: the kind's preset then). */
export interface OrgModuleColumns {
  kind?: string | null;
  groups_enabled?: boolean | null;
  customers_enabled?: boolean | null;
  stadgar_enabled?: boolean | null;
  invite_attendees?: boolean | null;
  show_on_status?: boolean | null;
}

/**
 * What this org actually has. The förening-only modules are false for every other kind whatever
 * a column says (stadgar, guests, the status page). Privat spaces have none.
 */
export function orgModules(org: OrgModuleColumns | null | undefined): OrgModules {
  const kind = org?.kind ?? "forening";
  if (kind === "privat") return { tree: false, customers: false, stadgar: false, guestInvites: false, statusPage: false };
  const preset = presetFor(presetOfKind(kind));
  const forening = kind === "forening";
  return {
    tree: org?.groups_enabled ?? preset.tree,
    // Kunder is gone for every org (PR E): no customer linking at Start and no customer briefs,
    // whatever orgs.customers_enabled says. The column, the data and the API stay.
    customers: false,
    stadgar: forening && (org?.stadgar_enabled ?? preset.stadgar),
    guestInvites: forening && org?.invite_attendees !== false,
    statusPage: forening && org?.show_on_status === true,
  };
}
