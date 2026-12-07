import { useTranslations } from "next-intl";
import { buttonVariants, type ButtonSize, type ButtonVariant } from "@/components/ui/button";
import { IconDownload } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

/** Where the Mac download starts: a 302 to the newest DMG in the update feed (app/ladda-ner/mac). */
export const MAC_DOWNLOAD_PATH = "/ladda-ner/mac";

/**
 * "Ladda ner för Mac". A plain link, not a client-side Link: it leaves for a file, so nothing is
 * prefetched and the browser handles the download.
 */
export function DownloadButton({
  size = "lg",
  variant = "primary",
  short = false,
  block = false,
  className,
}: {
  size?: ButtonSize;
  variant?: ButtonVariant;
  /** "Ladda ner" (the header) instead of "Ladda ner för Mac". */
  short?: boolean;
  block?: boolean;
  className?: string;
}) {
  const t = useTranslations("landing");
  return (
    <a href={MAC_DOWNLOAD_PATH} data-slot="button" className={cn(buttonVariants({ variant, size, block }), className)}>
      <IconDownload size={size === "lg" ? 20 : 18} aria-hidden="true" />
      <span>{short ? t("nav.download") : t("download")}</span>
    </a>
  );
}
