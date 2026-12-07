"use client";

import { usePathname } from "next/navigation";
import { startTransition, useEffect, useOptimistic, useState } from "react";
import { noteAccount } from "@/lib/realtime/browser";
import { AppLink, useWarmAhead } from "@/components/ui/AppLink";
import { orgTabHref } from "@/lib/orgs/tabs";
import { currentOrgId } from "@/lib/orgs/switch";
import { noteOrgVisit, recentFirst } from "@/lib/ui/recent-orgs";
import { ORG_REWARM_MS } from "@/lib/ui/warm";
import { useTranslations } from "next-intl";
import { useSlider } from "@/components/motion/Slider";
import { SubmitButton } from "@/components/ui/SubmitButton";
import type { FormAction } from "@/components/ui/ConfirmAction";
import { IconChevronDown, IconUser } from "@/components/ui/icons";
import { OrgSwitcher, useSwitcherOrgs } from "@/components/orgs/OrgSwitcher";
import { navLinkClass as baseLinkClass } from "@/components/ui/SiteHeader";
import { navSection, type NavSection } from "@/lib/nav/section";
import { SignOutForm } from "@/components/auth/SignOutForm";

// Four links (Hem · Privat · Organisationer · Konto) take their own row on a phone (SiteHeader
// `wideNav`): "Organisationer" is long, so Konto shrinks to an icon there.
const linkClass = `${baseLinkClass} relative max-[30rem]:px-1.5`;

/** How many orgs' pages are rendered ahead: the most recently opened (the rest load on intent). */
const WARM_ORGS = 4;

const SECTIONS: { href: NavSection; key: "home" | "privat" | "orgs" | "account" }[] = [
  { href: "/hem", key: "home" },
  { href: "/privat", key: "privat" },
  { href: "/orgs", key: "orgs" },
  { href: "/installningar", key: "account" },
];

/**
 * Top-rail links for the logged-in area (Hem = Mina uppgifter, the page after sign-in). On phones
 * and small tablets (below 768 px) the email and Logga ut drop out (Logga ut is on the Konto page), so the rail never scrolls
 * sideways. The current section's pill slides to a clicked link at once (optimistic, like the
 * förening tabs; components/motion/Slider.tsx). Hover is plain CSS (a background on the link, at
 * once): nothing runs on the main thread while the mouse moves over the rail.
 * Organisationer (0072) holds every org, föreningar and företag alike. With at least one org it
 * is the organisation switcher's trigger (a chevron; components/orgs/OrgSwitcher.tsx), whose menu
 * also leads to the list ("Alla organisationer"); with none it stays a plain link to /orgs.
 */
export function AppNav({ email, signOut, hasPrivat = false }: { email: string; signOut: FormAction; hasPrivat?: boolean }) {
  // Another account signed in on this tab: nothing the last one listened to keeps listening.
  useEffect(() => noteAccount(email), [email]);
  const t = useTranslations("common");
  const path = usePathname() ?? "";
  const [shownPath, setShownPath] = useOptimistic(path);
  const current = navSection(shownPath);
  const slider = useSlider<HTMLSpanElement>(current);
  const orgs = useSwitcherOrgs();
  // The Möten of the user's most recently opened orgs (up to four) is rendered ahead with its
  // data shortly after the page loads, in idle time, so going into one from the switcher or
  // Organisationer shows it from memory. Each at most once per 5 min (as long as next keeps it);
  // a refresh does not start it again. Nothing on a low-data connection (lib/ui/warm.ts).
  const here = currentOrgId(path);
  useEffect(() => {
    if (here) noteOrgVisit(here);
  }, [here]);
  const ids = orgs.map((o) => o.id).join(" ");
  const [warmIds, setWarmIds] = useState<string[]>([]);
  // After hydration (localStorage), and once per list: a visit reorders it for the next load.
  useEffect(() => setWarmIds(recentFirst(ids ? ids.split(" ") : [], WARM_ORGS)), [ids]);
  // The org on screen is left to the line below (it already shows; leaving it puts it back here).
  useWarmAhead(
    warmIds.filter((id) => id !== here).map((id) => orgTabHref(id, "moten")),
    true,
    { delay: 1_500, every: ORG_REWARM_MS, followClears: false },
  );
  // The org on screen is the one most likely gone back to: after a refresh cleared the router's
  // cache, its Möten is rendered ahead again (at most every 30 s), unless it is what shows.
  useWarmAhead(here ? [orgTabHref(here, "moten")] : [], true, { delay: 1_500, skipShown: true });
  return (
    <>
      <span
        ref={slider.ref}
        className="relative flex items-center gap-1 max-[30rem]:flex-1 max-[30rem]:justify-between max-[30rem]:gap-0"
        data-slider={slider.ready || undefined}
      >
        <span aria-hidden="true" data-slider-mark="active" className="pointer-events-none absolute top-0 left-0 rounded-md bg-sunk" style={slider.activeStyle} />
        {SECTIONS.map((s) =>
          s.key === "orgs" && orgs.length > 0 ? (
            <OrgSwitcher
              key={s.href}
              align="center"
              onNavigate={() => startTransition(() => setShownPath(s.href))}
              trigger={(open) => (
                <button type="button" className={`${linkClass} gap-1 max-[30rem]:gap-0.5`} data-slider-key={s.href} aria-current={current === s.href ? "page" : undefined}>
                  {t(s.key)}
                  <IconChevronDown
                    size={14}
                    aria-hidden="true"
                    className={`flex-none text-ink-3 motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out ${open ? "rotate-180" : ""}`}
                  />
                </button>
              )}
            />
          ) : (
          <AppLink
            key={s.href}
            className={linkClass}
            href={s.href}
            // Every section is rendered ahead and kept, so a click shows it from memory (revalidated
            // as it shows: Freshness.tsx). Privat only once its space exists: its first visit
            // creates it (lib/ui/links.ts); until then it warms its loading state only.
            prefetch="warm"
            // Switched between quickly: no view transition to wait on (the page rises in instead).
            viewTransition={false}
            data={s.key === "privat" ? hasPrivat : undefined}
            data-slider-key={s.href}
            aria-current={current === s.href ? "page" : undefined}
            // Urgent, so it lands with the click; the navigation's own transition settles it.
            onNavigate={() => startTransition(() => setShownPath(s.href))}
          >
            {s.key === "account" ? (
              <>
                <IconUser className="hidden max-[30rem]:block" />
                <span className="max-[30rem]:sr-only">{t(s.key)}</span>
              </>
            ) : (
              t(s.key)
            )}
          </AppLink>
          ),
        )}
      </span>
      {email && (
        <span className="max-w-[14rem] truncate text-xs text-ink-3 max-md:hidden" title={email}>
          {email}
        </span>
      )}
      {/* Signing out drops every live listen first (0099_realtime.sql). */}
      <SignOutForm action={signOut} className="max-md:hidden">
        <SubmitButton variant="ghost" size="sm" pendingLabel={t("signingOut")}>
          {t("signOut")}
        </SubmitButton>
      </SignOutForm>
    </>
  );
}
