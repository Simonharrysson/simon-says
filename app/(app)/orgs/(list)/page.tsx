import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { OrgsView } from "@/components/views/OrgsView";
import { listMyOrgs } from "@/lib/db/orgs";
import { presetOfKind } from "@/lib/orgs/modules";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { orgsNotice } from "@/lib/ui/messages";
import { logoUrl } from "@/lib/orgs/logo";
import { createOrgAction } from "../actions";
import { Fresh } from "@/components/views/Fresh";

export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("orgs"))("metaTitle") };
}

/** Organisationer (0072): every org the user is in, förening and företag alike, and "Skapa en organisation". */
export default async function OrgsPage({ searchParams }: { searchParams: Promise<{ fel?: string; klart?: string }> }) {
  // Stamped before any read: a copy is never taken for newer than its data (Freshness.tsx).
  const renderedAt = Date.now();
  const { fel, klart } = await searchParams;
  const db = await createSupabaseServerClient();
  const orgs = await listMyOrgs(db);
  const notice = orgsNotice(fel, klart, await getLocale());

  return (
    <>
      <Fresh renderedAt={renderedAt} />
      <OrgsView
        orgs={orgs.map(({ id, name, role, kind, logo_updated_at }) => ({ id, name, role, kind: presetOfKind(kind), logoUrl: logoUrl(id, logo_updated_at) }))}
        notice={fel === "invalid" ? null : notice}
        nameError={fel === "invalid" ? notice?.text : undefined}
        createOrg={createOrgAction}
      />
    </>
  );
}
