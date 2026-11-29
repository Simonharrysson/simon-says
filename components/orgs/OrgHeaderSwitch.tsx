"use client";

import { useTranslations } from "next-intl";
import { IconChevronDown } from "@/components/ui/icons";
import { OrgSwitcher } from "./OrgSwitcher";

/** The org header's chevron beside the name: opens the organisation switcher (components/orgs/OrgSwitcher.tsx). */
export function OrgHeaderSwitch() {
  const t = useTranslations("common.switcher");
  return (
    <OrgSwitcher
      align="start"
      trigger={(open) => (
        <button
          type="button"
          aria-label={t("label")}
          data-org-switch
          className="press inline-grid size-11 flex-none place-items-center self-center rounded-md text-ink-3 hover:bg-sunk hover:text-ink aria-expanded:bg-sunk aria-expanded:text-ink motion-safe:transition-colors motion-safe:duration-150"
        >
          <IconChevronDown size={20} aria-hidden="true" className={`motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out ${open ? "rotate-180" : ""}`} />
        </button>
      )}
    />
  );
}
