import { AppLink } from "@/components/ui/AppLink";
import { useTranslations } from "next-intl";
import { LanguageSwitch } from "./LanguageSwitch";

const REPO = "https://github.com/Simonharrysson/simon-says";

export function SiteFooter() {
  const t = useTranslations("common");
  return (
    <footer className="border-t border-line py-8 text-sm text-ink-3 [&_a]:text-ink-2">
      <div className="mx-auto flex w-full max-w-page flex-wrap items-center justify-between gap-x-6 gap-y-3 px-gutter">
        <p>{t("footerTagline")}</p>
        <nav aria-label={t("footerNav")} className="flex flex-wrap items-center gap-5">
          <AppLink href="/status">{t("status")}</AppLink>
          <AppLink href="/integritet">{t("privacy")}</AppLink>
          <AppLink href="/trygghet">{t("trust")}</AppLink>
          <a href={REPO} rel="noopener">
            {t("sourceCode")}
          </a>
          <LanguageSwitch />
        </nav>
      </div>
    </footer>
  );
}
