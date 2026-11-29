import { AppLink } from "@/components/ui/AppLink";
import type { ReactNode } from "react";
import { IconArrowLeft } from "./icons";

/** The page title: 32px, wraps anywhere. */
export const pageTitleClass = "text-2xl wrap-anywhere";

export function PageHeader({
  title,
  meta,
  actions,
  back,
  titleAside,
}: {
  title: ReactNode;
  /** Beside the heading, outside it (the org header's switcher chevron): not part of its name. */
  titleAside?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  back?: { href: string; label: string };
}) {
  const heading = (
    <h1 className={pageTitleClass} style={{ viewTransitionName: "page-title" }}>
      {title}
    </h1>
  );
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div>
        {back && (
          <AppLink className="mb-3 inline-flex items-center gap-1 text-sm text-ink-3 no-underline hover:text-ink" href={back.href}>
            <IconArrowLeft size={16} />
            {back.label}
          </AppLink>
        )}
        {/* `page-title`: a link navigation morphs the old page's heading into this one (app/globals.css). */}
        {titleAside ? (
          <div className="flex items-center gap-1">
            {heading}
            {titleAside}
          </div>
        ) : (
          heading
        )}
        {meta && <div className="mt-2">{meta}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-3">{actions}</div>}
    </header>
  );
}
