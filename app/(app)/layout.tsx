import { ViewTransition, type ReactNode } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { signOut } from "@/app/login/actions";
import { AppNav } from "@/components/views/AppNav";
import { RefreshOnBack } from "@/components/views/RefreshOnBack";
import { ViewTransitionGuard } from "@/components/motion/ViewTransitionGuard";
import { SiteFooter } from "@/components/ui/SiteFooter";
import { SiteHeader } from "@/components/ui/SiteHeader";
import { myForetagIds } from "@/lib/db/foretag";
import { canCreateForetag } from "@/lib/foretag/gate";
import { markInviteReturn, RETURN_COOKIE } from "@/lib/growth/claim";
import { createSupabaseServerClient } from "@/lib/supabase/server";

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
  // Företag (0050) is its own section, shown to a company's members and to those who may create one.
  const companyIds = await myForetagIds(supabase, user.id).catch(() => []);
  const showForetag = companyIds.length > 0 || canCreateForetag(user.email);

  return (
    <>
      <SiteHeader
        homeHref="/hem"
        wideNav={showForetag}
        nav={<AppNav email={user.email ?? ""} signOut={signOut} showForetag={showForetag} companyIds={companyIds} />}
      />
      {/* Link navigations (AppLink tags them "nav") crossfade the page under a still header.
          Tab switches ("tab") don't animate here: their panel swap is a sync render, so
          OrgTabsShell fades the panel with CSS. Refreshes, server actions and back/forward don't
          animate. CSS: app/globals.css "View transitions". */}
      <ViewTransition default="none" update={{ nav: "page-nav", default: "none" }}>
        <main id="innehall" className="flex-1 pt-8 pb-16">
          {children}
        </main>
      </ViewTransition>
      <SiteFooter />
      <RefreshOnBack />
      <ViewTransitionGuard />
    </>
  );
}
