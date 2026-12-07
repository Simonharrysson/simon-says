import { useTranslations } from "next-intl";
import { Wordmark } from "@/components/ui/Wordmark";
import { cn } from "@/lib/utils";
import { DownloadButton } from "./DownloadButton";
import { HeaderFrame } from "./HeaderFrame";
import { MobileMenu } from "./MobileMenu";

/** The landing's sections, in page order: the header links and the sheet menu use the same list. */
export const LANDING_NAV = [
  { href: "#sa-funkar-det", key: "how" },
  { href: "#trygghet", key: "privacy" },
  { href: "#faq", key: "faq" },
] as const;

export const landingLinkClass =
  "inline-flex min-h-10 items-center rounded-md px-3 text-sm font-medium text-ink-2 no-underline press hover:bg-sunk hover:text-ink hover:no-underline";

/**
 * The landing's own top rail (the other public pages keep SiteHeader): section links, Logga in
 * (or Till appen when signed in) and the one primary action, "Ladda ner"; a sheet menu on narrow
 * screens. It blurs what scrolls under it once the page has moved (HeaderFrame).
 */
export function LandingHeader({ signedIn }: { signedIn: boolean }) {
  const t = useTranslations("landing");
  const links = LANDING_NAV.map((l) => ({ href: l.href, label: t(`nav.${l.key}`) }));
  return (
    <HeaderFrame>
      <div className="mx-auto flex min-h-16 w-full max-w-page items-center gap-2 px-gutter">
        <Wordmark />
        <nav aria-label={t("nav.label")} className="ml-6 hidden items-center gap-0.5 min-[64rem]:flex">
          {links.map((l) => (
            <a key={l.href} className={landingLinkClass} href={l.href}>
              {l.label}
            </a>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <a className={cn(landingLinkClass, "hidden min-[64rem]:inline-flex")} href={signedIn ? "/hem" : "/login"}>
            {signedIn ? t("toApp") : t("nav.signIn")}
          </a>
          <DownloadButton size="md" short className="max-[22rem]:hidden" />
          <MobileMenu links={links} signedIn={signedIn} />
        </div>
      </div>
    </HeaderFrame>
  );
}
