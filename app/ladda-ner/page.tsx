import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { DownloadButton } from "@/components/landing/DownloadButton";
import { buttonVariants } from "@/components/ui/button";
import { IconRefresh } from "@/components/ui/icons";
import { PublicShell } from "@/components/views/PublicShell";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("landing.fetch");
  return { title: t("metaTitle"), robots: { index: false, follow: false } };
}

/**
 * The Mac download's own page. /ladda-ner/mac sends people here with `?fel=1` when the update feed
 * can't be read: a calm note, a retry, and the browser as the way in meanwhile. Without `fel`,
 * just the download.
 */
export default async function DownloadPage({ searchParams }: { searchParams: Promise<{ fel?: string }> }) {
  const { fel } = await searchParams;
  const t = await getTranslations("landing");
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const failed = fel !== undefined;
  return (
    <PublicShell signedIn={Boolean(user)}>
      <div className="mx-auto flex w-full max-w-[36rem] flex-col items-start gap-4 px-gutter py-[clamp(2rem,8vw,6rem)]">
        <h1 className="font-logo text-[clamp(2.25rem,1.6rem+2.6vw,3.25rem)] leading-[1.04] font-normal tracking-[-0.01em] [font-synthesis:none]">
          {failed ? t("fetch.errorTitle") : t("fetch.title")}
        </h1>
        <p className="text-lg text-ink-2" role={failed ? "status" : undefined}>
          {failed ? t("fetch.errorText") : t("fetch.text")}
        </p>
        <div className="flex flex-wrap items-center gap-2 pt-2">
          {failed ? (
            <a href="/ladda-ner/mac" className={buttonVariants({ variant: "primary", size: "lg" })}>
              <IconRefresh size={20} aria-hidden="true" />
              <span>{t("fetch.retry")}</span>
            </a>
          ) : (
            <DownloadButton />
          )}
          <a href={user ? "/hem" : "/login?next=/hem"} className={buttonVariants({ variant: "ghost", size: "lg" })}>
            {user ? t("toApp") : t("web")}
          </a>
        </div>
        <p className="text-sm text-ink-3">{t("downloadNote")}</p>
      </div>
    </PublicShell>
  );
}
