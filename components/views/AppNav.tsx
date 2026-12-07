"use client";

import { usePathname } from "next/navigation";
import { startTransition, useEffect, useOptimistic } from "react";
import { noteAccount } from "@/lib/realtime/browser";
import { AppLink, useWarmAhead } from "@/components/ui/AppLink";
import { orgTabHref } from "@/lib/orgs/tabs";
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

/** How many orgs' pages are rendered ahead (the switcher's list beyond that loads on intent). */
const WARM_ORGS = 8;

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
 * förening tabs), and a hover pill follows the mouse (components/motion/Slider.tsx).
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
  // Every org's page (the first eight) is rendered ahead with its data shortly after the page
  // loads, in idle time, so going into one from the switcher or Organisationer shows it from
  // memory. Again after a refresh cleared the router's cache, at most once a minute per org.
  useWarmAhead(
    orgs.slice(0, WARM_ORGS).map((o) => orgTabHref(o.id, "moten")),
    true,
    { delay: 1_500, every: 60_000 },
  );
  return (
    <>
      <span
        ref={slider.ref}
        className="relative flex items-center gap-1 max-[30rem]:flex-1 max-[30rem]:justify-between max-[30rem]:gap-0"
        data-slider={slider.ready || undefined}
        {...slider.hoverProps}
      >
        <span aria-hidden="true" ref={slider.hoverRef} data-slider-mark="hover" className="pointer-events-none absolute top-0 left-0 rounded-md bg-sunk" style={slider.hoverStyle} />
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
