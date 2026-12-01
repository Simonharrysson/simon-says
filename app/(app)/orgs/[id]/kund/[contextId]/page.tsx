import { orgModules } from "@/lib/orgs/modules";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound, redirect } from "next/navigation";
import { after } from "next/server";
import { CustomerView } from "@/components/foretag/CustomerView";
import { loadCustomerGrid } from "@/lib/customers/load";
import { loadOverviewInput } from "@/lib/dashboard/load";
import { openTasks } from "@/lib/dashboard/overview";
import { refreshCustomerLogo } from "@/lib/customers/logos";
import { isUuid } from "@/lib/db/ids";
import { getOrg, myRole } from "@/lib/db/orgs";
import { loadCustomerPage } from "@/lib/foretag/page";
import type { Locale } from "@/lib/i18n/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { orgNotice } from "@/lib/ui/messages";
import { renameCustomerAction } from "../../../foretag-actions";

export const dynamic = "force-dynamic";
export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("foretag"))("customers.title"), robots: { index: false, follow: false } };
}

/** A customer (0050, 0085): what the viewer may read about them (RLS and their brief tier). Members only. */
export default async function CustomerPage({ params, searchParams }: { params: Promise<{ id: string; contextId: string }>; searchParams: Promise<{ fel?: string }> }) {
  const { id, contextId } = await params;
  const { fel } = await searchParams;
  if (!isUuid(id) || !isUuid(contextId)) notFound();
  const db = await createSupabaseServerClient();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect(`/login?next=/orgs/${id}/kund/${contextId}`);
  const org = await getOrg(db, id);
  // The Kunder module (0072): off, the customer pages are gone too (the data stays).
  if (!org || !orgModules(org).customers) notFound();
  const role = await myRole(db, id);
  if (!role) notFound();
  const [page, grid, input] = await Promise.all([
    loadCustomerPage(db, id, contextId),
    loadCustomerGrid(db, id, { id: user.id, isAdmin: role === "admin" }, true),
    loadOverviewInput(db, id).catch(() => null),
  ]);
  const card = grid.cards.find((c) => c.id === contextId);
  if (!page || !card) notFound();
  const logo = grid.fetchLogos.find((c) => c.id === contextId);
  if (logo) after(() => refreshCustomerLogo(id, logo.id, logo.host).then(() => undefined).catch(() => undefined));
  const locale = (await getLocale()) as Locale;
  return (
    <CustomerView
      orgId={id}
      card={card}
      meetings={page.meetings.map((m) => ({
        id: m.id,
        date: m.started_at.slice(0, 10),
        source: "simonsays" as const,
        label: m.title?.trim() || null,
        live: m.status === "live" || m.status === "ending",
        decisions: [],
        tasks: [],
      }))}
      // Only tasks that are certainly open: open in their carry chain (as on Mina uppgifter), never
      // a row whose task was closed in a later meeting.
      openTasks={(() => {
        if (!input) return [];
        const open = new Set(openTasks(id, input, new Date()).flatMap((g) => g.tasks).map((t) => t.origin));
        return page.openTasks.filter((r) => open.has(`${r.meeting_id}:${r.id}`));
      })()}
      notice={orgNotice(fel, undefined, locale)}
      rename={role === "admin" ? renameCustomerAction : null}
      stale={grid.stale}
    />
  );
}
