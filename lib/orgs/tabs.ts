// Which tab of an organisation's page to show (Möten, Personer, Inställningar). Pure.
//
// The page is about meetings: Kunder and Översikt are no longer tabs (Kunder's data and the
// customer page stay; Översikt's goals are gone and "Läs in gamla protokoll" sits on Möten).
// An old `?flik=kunder` or `?flik=oversikt` link is sent to Möten (the page redirects, `isRetiredTab`).
//
// `?flik=` picks it; Inställningar is for admins only (anyone else gets Möten). Server actions
// redirect to the bare page with `?fel=` / `?klart=`: a code that belongs to a setting opens
// Inställningar, so the message shows next to what it is about (the actions stay unchanged).
// "Koppla kalender" in Inställningar returns through `/orgs/<id>/installningar` (a plain path).

export type OrgTabId = "moten" | "personer" | "installningar";

/** A tab that no longer exists (Kunder, Översikt): its links redirect to Möten. */
export const isRetiredTab = (flik: string | null | undefined) => flik === "kunder" || flik === "oversikt";

/**
 * Where a retired tab's link lands: Möten. An old Översikt link that opened the protocol import
 * (`&import=1`, Google's consent coming back with `&drive=`) keeps them: the import is on Möten now.
 */
export function retiredTabHref(orgId: string, params: { import?: string; drive?: string }): string {
  if (params.import !== "1") return orgTabHref(orgId, "moten");
  const drive = params.drive === "ok" || params.drive === "nej" || params.drive === "fel" || params.drive === "konto" ? `&drive=${params.drive}` : "";
  return `${orgTabHref(orgId, "moten")}?import=1${drive}`;
}

/** `?fel=` / `?klart=` codes of Inställningar's forms (lib/ui/messages.ts, app/(app)/orgs/actions.ts). */
export function isSettingsCode(code: string | null | undefined): boolean {
  if (!code) return false;
  return ["namn", "personnamn", "sammanfattning", "kalender", "medlem", "rollnamn", "roll-admin", "funktioner"].includes(code) || /^(medlem|admin|org)-/.test(code);
}

export function orgTab(input: {
  flik?: string;
  isAdmin: boolean;
  /** The page notice's code (`?fel=` / `?klart=`), if any. */
  noticeCode?: string | null;
  /** The tree module is on (0072): the Personer tab exists (everyone reads it, admins edit it). */
  tree?: boolean;
}): OrgTabId {
  const { flik, isAdmin } = input;
  if (flik === "personer" && input.tree) return "personer";
  if (!isAdmin) return "moten";
  // Personer without the tree: its switch and the people list sit in Inställningar.
  if (flik === "installningar" || flik === "personer") return "installningar";
  if (flik) return "moten";
  if (isSettingsCode(input.noticeCode)) return "installningar";
  return "moten";
}

/** The link of each tab. */
export function orgTabHref(orgId: string, tab: OrgTabId): string {
  return tab === "moten" ? `/orgs/${orgId}` : `/orgs/${orgId}?flik=${tab}`;
}

// Inställningar's sections (`?flik=installningar&del=`): every setting of the förening lives in
// exactly one of them. Without `del`, a settings form's message picks the section it is about.
// "funktioner" is no tab of the sub-nav: it is "Fler funktioner", the closed-by-default part under
// the sections (components/settings/SettingsSections.tsx); a link to it opens it.

export const SETTINGS_SECTIONS = ["foreningen", "styrelsen", "moten", "efter-motet", "funktioner", "radera"] as const;
export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number];

export const isSettingsSection = (v: unknown): v is SettingsSectionId => typeof v === "string" && (SETTINGS_SECTIONS as readonly string[]).includes(v);

/** The section a `?fel=` / `?klart=` code belongs to (null: none in particular). */
export function sectionForCode(code: string | null | undefined): SettingsSectionId | null {
  if (!code) return null;
  if (code === "namn") return "foreningen";
  if (code === "sammanfattning") return "efter-motet";
  if (code === "kalender" || code.startsWith("kalender-")) return "moten";
  if (code.startsWith("org-")) return "radera";
  if (["personnamn", "rollnamn", "roll-admin", "medlem"].includes(code) || /^(medlem|admin)-/.test(code)) return "styrelsen";
  // Fler funktioner (0072, closed by default): the module switches and Grupper (0054).
  if (["grupp", "grupp-arkiv", "placering", "grupper", "funktioner"].includes(code)) return "funktioner";
  return null;
}

/** The section to open: `?del=`, else the one a form's message is about (`notice`, or its code), else Föreningen. */
export function settingsSection(input: { del?: string | null; notice?: SettingsSectionId | null; noticeCode?: string | null }): SettingsSectionId {
  if (isSettingsSection(input.del)) return input.del;
  return input.notice ?? sectionForCode(input.noticeCode) ?? "foreningen";
}

/** The link to one section of Inställningar. */
export function settingsHref(orgId: string, section: SettingsSectionId): string {
  return `${orgTabHref(orgId, "installningar")}&del=${section}`;
}

/** Old anchors of the one long page (summary e-mails link `#sammanfattning`) → their section. */
export const HASH_SECTIONS: Record<string, SettingsSectionId> = {
  "#installningar": "foreningen",
  "#om-oss": "foreningen",
  "#styrelsen": "styrelsen",
  "#bjud-in": "styrelsen",
  "#kalender": "moten",
  "#sammanfattning": "efter-motet",
};
