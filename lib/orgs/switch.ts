// The organisation switcher (top rail and org header): where a switch to another org lands. Pure.
//
// Switching keeps the tab, and Inställningar's section, when the target org has them: from
// `/orgs/A?flik=installningar&del=moten` to `/orgs/B?flik=installningar&del=moten` when the user is
// admin in B. A tab the target lacks (Kunder, Personer: its modules; Inställningar: not admin there)
// falls back to the org's default tab (the bare page). Every other parameter (`?fel=`, `?klart=`,
// `?kalender=`, `?valkommen=`) belongs to the page it came from and is dropped. A sub-page (a
// meeting, a customer, Förbered, Protokoll) is about the org it is in, so it lands on the default tab.

import type { OrgPreset } from "./modules";
import { isSettingsSection, orgTabHref, type OrgTabId } from "./tabs";

/** One org in the switcher: only what the user already sees on /orgs. */
export interface SwitcherOrg {
  id: string;
  name: string;
  kind: OrgPreset;
  /** The org's icon (its logo route, member-checked), or null for the monogram. */
  iconUrl: string | null;
  role: "admin" | "member";
  /** The tabs this org shows this user (lib/orgs/tabs.ts, its modules and the role). */
  tabs: OrgTabId[];
}

/** The tabs an org's page shows (OrgDetailView's TABS): Kunder and Personer by module, Inställningar for admins. */
export function switcherTabs(input: { customers: boolean; tree: boolean; isAdmin: boolean }): OrgTabId[] {
  const tabs: OrgTabId[] = ["moten", "oversikt"];
  if (input.customers) tabs.push("kunder");
  if (input.tree) tabs.push("personer");
  if (input.isAdmin) tabs.push("installningar");
  return tabs;
}

const ORG_PAGE = /^\/orgs\/([0-9a-f-]{36})\/?$/i;

/**
 * The link to `target` from the page at `pathname` + `search`. Only the org page itself (any of its
 * tabs) passes its tab on; anywhere else (Hem, /orgs, a meeting) opens the target's default tab.
 */
export function switchHref(target: Pick<SwitcherOrg, "id" | "tabs">, from: { pathname: string; search: string }): string {
  if (!ORG_PAGE.test(from.pathname)) return orgTabHref(target.id, "moten");
  const params = new URLSearchParams(from.search);
  const flik = params.get("flik");
  const tab = target.tabs.find((t) => t === flik);
  if (!tab || tab === "moten") return orgTabHref(target.id, "moten");
  const href = orgTabHref(target.id, tab);
  const del = params.get("del");
  return tab === "installningar" && isSettingsSection(del) ? `${href}&del=${del}` : href;
}

/** The org whose page `pathname` is (any of its pages), or null. */
export function currentOrgId(pathname: string): string | null {
  return pathname.match(/^\/orgs\/([0-9a-f-]{36})(?:\/|$)/i)?.[1] ?? null;
}

/** With more orgs than this the switcher gets a search field. */
export const SWITCHER_SEARCH_FROM = 7;
