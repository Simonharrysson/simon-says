import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { OrgsView } from "@/components/views/OrgsView";
import { listMyOrgs } from "@/lib/db/orgs";
import { canCreateForetag } from "@/lib/foretag/gate";
import { presetOfKind, type OrgPreset } from "@/lib/orgs/modules";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { orgsNotice } from "@/lib/ui/messages";
import { logoUrl } from "@/lib/orgs/logo";
import { upgradeLegacyIcons } from "@/lib/orgs/icon-upgrade";
import { createOrgAction } from "../actions";

export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("orgs"))("metaTitle") };
}

/** Organisationer (0072): every org the user is in, förening and företag alike, and "Skapa en organisation". */
export default async function OrgsPage({ searchParams }: { searchParams: Promise<{ fel?: string; klart?: string }> }) {
  const { fel, klart } = await searchParams;
  const db = await createSupabaseServerClient();
  const [listed, { data: me }] = await Promise.all([listMyOrgs(db), db.auth.getUser()]);
  // Logos from before 0076 become square icons once, before the HTML carries their URL.
  const orgs = await upgradeLegacyIcons(listed);
  const notice = orgsNotice(fel, klart, await getLocale());
  // A Företag only for the allow-list until a DPA exists (lib/foretag/gate.ts; the action checks again).
  const kinds: OrgPreset[] = canCreateForetag(me.user?.email) ? ["forening", "foretag", "annat"] : ["forening", "annat"];

  return (
    <OrgsView
      orgs={orgs.map(({ id, name, role, kind, logo_updated_at }) => ({ id, name, role, kind: presetOfKind(kind), logoUrl: logoUrl(id, logo_updated_at) }))}
      notice={fel === "invalid" ? null : notice}
      nameError={fel === "invalid" ? notice?.text : undefined}
      createOrg={createOrgAction}
      kinds={kinds}
    />
  );
}
