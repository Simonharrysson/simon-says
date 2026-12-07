import "server-only";
import { cache } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logoUrl } from "./logo";
import { orgModules, presetOfKind } from "./modules";
import { switcherTabs, type SwitcherOrg } from "./switch";

// The organisation switcher's list (lib/orgs/switch.ts), read once by the app layout as the user
// (RLS: their own orgs only) and handed to the client through OrgSwitcherProvider. Only what /orgs
// already shows leaves the server: never the invite code or any other column. A failed read hides
// the switcher (the rail keeps its plain link); it never breaks the page.

const COLUMNS = "id, name, kind, logo_updated_at, groups_enabled, customers_enabled, created_at, org_members!inner(role)";

interface Row {
  id: string;
  name: string;
  kind: string | null;
  logo_updated_at: string | null;
  groups_enabled: boolean | null;
  customers_enabled: boolean | null;
  org_members: { role: "admin" | "member" }[];
}

/**
 * The switcher's orgs, and whether the user's Privat space exists yet (the same read; then /privat
 * only reads on GET and may be rendered ahead: components/views/AppNav.tsx).
 */
export const loadSwitcherOrgs = cache(async (db: SupabaseClient, userId: string): Promise<{ orgs: SwitcherOrg[]; hasPrivat: boolean }> => {
  try {
    const { data, error } = await db.from("orgs").select(COLUMNS).eq("org_members.user_id", userId).order("created_at");
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as unknown as Row[];
    const hasPrivat = rows.some((o) => o.kind === "privat");
    const orgs: SwitcherOrg[] = rows
      .filter((o) => (o.kind ?? "forening") !== "privat")
      .map((o) => {
        const role = o.org_members[0]?.role === "admin" ? "admin" : "member";
        const modules = orgModules(o);
        return {
          id: o.id,
          name: o.name,
          kind: presetOfKind(o.kind),
          iconUrl: logoUrl(o.id, o.logo_updated_at),
          role,
          tabs: switcherTabs({ tree: modules.tree, isAdmin: role === "admin" }),
        };
      });
    return { orgs, hasPrivat };
  } catch (err) {
    console.error(`org switcher: ${(err as Error).message}`);
    return { orgs: [], hasPrivat: false };
  }
});
