import { Suspense, ViewTransition, type ReactNode } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { signOut } from "@/app/login/actions";
import { AppNav } from "@/components/views/AppNav";
import { DriveConsentNotice } from "@/components/google/DriveConsentNotice";
import { TrackWrites } from "@/components/views/Freshness";
import { StaleClient } from "@/components/views/StaleClient";
import { ViewTransitionGuard } from "@/components/motion/ViewTransitionGuard";
import { PageEntrance } from "@/components/motion/PageEntrance";
import { SiteFooter } from "@/components/ui/SiteFooter";
import { SiteHeader } from "@/components/ui/SiteHeader";
import { markInviteReturn, RETURN_COOKIE } from "@/lib/growth/claim";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { OrgSwitcherProvider } from "@/components/orgs/OrgSwitcher";
import { loadSwitcherOrgs } from "@/lib/orgs/switcher-data";

export const dynamic = "force-dynamic";

/** Logged-in area. Every page below reads data server-side with the user's session. */
export default async function AppLayout({ children }: { children: ReactNode }) {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  // The growth loop's "came back within 7 days" (0067): only for a browser that claimed an invite.
  if ((await cookies()).has(RETURN_COOKIE)) after(() => markInviteReturn(user.id).catch(() => {}));
  // The organisation switcher's list (top rail and org header), once per layout render: the layout
  // stays mounted across client navigations, so pages never read it again.
  const { orgs, hasPrivat } = await loadSwitcherOrgs(supabase, user.id);

  return (
    <OrgSwitcherProvider orgs={orgs}>
      <SiteHeader
        homeHref="/hem"
        // Hem · Privat · Organisationer · Konto: its own row on a phone (0072).
        wideNav
        nav={<AppNav email={user.email ?? ""} signOut={signOut} hasPrivat={hasPrivat} />}
      />
      {/* Link navigations (AppLink tags them "nav") crossfade the page under a still header; the top
          rail's and the switcher's don't (switched quickly, they must never wait on an animation):
          their page rises in instead (PageEntrance).
          Tab switches ("tab") don't animate here: their panel swap is a sync render, so
          OrgTabsShell fades the panel with CSS. Refreshes, server actions and back/forward don't
          animate. CSS: app/globals.css "View transitions". */}
      <ViewTransition default="none" update={{ nav: "page-nav", default: "none" }}>
        <main id="innehall" className="flex-1 pt-8 pb-16">
          <Suspense fallback={null}>
            <DriveConsentNotice />
          </Suspense>
          <PageEntrance>{children}</PageEntrance>
        </main>
      </ViewTransition>
      <SiteFooter />
      <TrackWrites accountId={user.id} />
      {/* Reads the URL (back/forward): its own boundary, so nothing waits on it. */}
      <Suspense fallback={null}>
        <StaleClient />
      </Suspense>
      <ViewTransitionGuard />
    </OrgSwitcherProvider>
  );
}
