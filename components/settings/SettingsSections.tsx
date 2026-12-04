"use client";

import { useTranslations } from "next-intl";
import { useSearchParams } from "next/navigation";
import { Activity, createContext, useContext, useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { HASH_SECTIONS, isSettingsSection, SETTINGS_SECTIONS, settingsSection, type SettingsSectionId } from "@/lib/orgs/tabs";
import { RememberedDisclosure } from "@/components/ui/RememberedDisclosure";
import { MORE_FEATURES_COOKIE } from "@/lib/ui/disclosure";
import { cn } from "@/lib/utils";

/**
 * Inställningar's sub-nav and its five sections (Föreningen · Styrelsen och medlemmar · Möten ·
 * Efter mötet · Radera), and under them "Fler funktioner": closed by default, remembered. Every
 * section is rendered by the server; a click shows another one at
 * once (kept mounted in <Activity>, so drafts survive) and records it in the URL
 * (`?flik=installningar&del=moten`, pushState: deep-linkable, reloadable, back works). A sidebar
 * from 1024 px, a row of chips below.
 *
 * Which section shows: `?del=` when the URL has one; otherwise the last one shown here (the tab
 * link carries no `del`, so coming back to the tab keeps it), except that Back to an entry
 * without `del` shows the default section again. A form's message (`?fel=`/`?klart=`,
 * the server redirects to the bare page) opens the section it is about: `notice`, followed
 * whenever the server sends a new one.
 */

const SectionNav = createContext<(id: SettingsSectionId) => void>(() => {});

/** Show another section (e.g. Röster's "Lägg till styrelsen" → Styrelsen och medlemmar). */
export const useSettingsSection = () => useContext(SectionNav);

export function SettingsSections({
  notice = null,
  sections,
  moreOpen = false,
}: {
  notice?: SettingsSectionId | null;
  /** Every section but "funktioner"; that one is Fler funktioner, under the sections (closed by default). */
  sections: Record<SettingsSectionId, ReactNode>;
  /** Fler funktioner was left open (its cookie, read on the server). */
  moreOpen?: boolean;
}) {
  const t = useTranslations("org.settings");
  // One set of words for every organisation (PR E): Organisationen, Medlemmar.
  const label = (id: SettingsSectionId) => t(`sections.${id}`);
  // Fler funktioner is no tab: the features most never need, one click away under the sections.
  const offered = SETTINGS_SECTIONS.filter((id) => id !== "funktioner");
  const params = useSearchParams();
  const del = params.get("del");
  const [kept, setKept] = useState<SettingsSectionId>(() => settingsSection({ del, notice }));
  const [seenNotice, setSeenNotice] = useState(notice);
  const [switched, setSwitched] = useState(false);
  if (seenNotice !== notice) {
    setSeenNotice(notice);
    if (notice && !isSettingsSection(del)) setKept(notice);
  }
  if (isSettingsSection(del) && del !== kept) setKept(del);
  const wanted: SettingsSectionId = isSettingsSection(del) ? del : kept;
  // A link to Fler funktioner (`del=funktioner`, a message about groups): Fler funktioner alone,
  // opened, at the top (server-rendered, so nothing scrolls or moves once the page is there).
  const toMore = wanted === "funktioner";
  const active: SettingsSectionId = wanted;

  const hrefFor = (id: SettingsSectionId) => {
    const next = new URLSearchParams(params.toString());
    next.set("flik", "installningar");
    next.set("del", id);
    // A form's message belongs to the section it came from.
    next.delete("fel");
    next.delete("klart");
    return `?${next.toString()}`;
  };
  const show = (id: SettingsSectionId, how: "push" | "replace" = "push") => {
    if (id === wanted) return;
    setSwitched(true);
    setKept(id);
    window.history[how === "push" ? "pushState" : "replaceState"](null, "", hrefFor(id));
  };

  // Back (or forward) to an entry without `?del=`, e.g. the tab as first opened: its own section,
  // the default (or the one its message is about), not the one shown last.
  useEffect(() => {
    const onPop = () => {
      const d = new URLSearchParams(window.location.search).get("del");
      if (!isSettingsSection(d)) setKept(notice ?? "foreningen");
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [notice]);

  // An old link to the one long page (`#sammanfattning` in a summary e-mail) opens its section.
  useEffect(() => {
    const id = HASH_SECTIONS[window.location.hash];
    if (id && !isSettingsSection(new URLSearchParams(window.location.search).get("del"))) {
      setKept(id);
      window.history.replaceState(null, "", `${hrefFor(id)}`);
    }
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onNav = (e: MouseEvent<HTMLAnchorElement>, id: SettingsSectionId) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    show(id);
  };

  return (
    <SectionNav.Provider value={show}>
      <div className="grid items-start gap-6 lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-8">
        <nav aria-label={t("navLabel")} className="lg:sticky lg:top-20">
          <ul className="flex flex-wrap gap-2 lg:flex-col lg:gap-0.5">
            {offered.map((id) => (
              <li key={id}>
                <a
                  href={hrefFor(id)}
                  onClick={(e) => onNav(e, id)}
                  aria-current={id === active ? "true" : undefined}
                  className={cn(
                    "inline-flex min-h-10 items-center rounded-full border border-line bg-surface px-3.5 text-sm font-medium text-ink-2 no-underline transition-colors duration-150 ease-out hover:border-control hover:text-ink hover:no-underline max-md:min-h-11",
                    "aria-[current=true]:border-ink aria-[current=true]:bg-ink aria-[current=true]:text-on-ink",
                    "lg:flex lg:min-h-9 lg:w-full lg:rounded-md lg:border-transparent lg:bg-transparent lg:px-3 lg:hover:border-transparent lg:hover:bg-sunk",
                    "lg:aria-[current=true]:border-transparent lg:aria-[current=true]:bg-sunk lg:aria-[current=true]:text-ink",
                    id === "radera" && "lg:mt-3",
                  )}
                >
                  {label(id)}
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="flex min-w-0 flex-col gap-6">
          {offered.map((id) => (
            <Activity key={id} mode={id === active ? "visible" : "hidden"}>
              <div
                data-settings-section={id}
                className={cn("flex flex-col gap-6", switched && "motion-safe:animate-[tab-in_180ms_var(--ease-out)_backwards]")}
              >
                {sections[id]}
              </div>
            </Activity>
          ))}
          {/* Not under Radera: nothing else belongs next to deleting the organisation. Kept mounted
              (hidden there), so it stays as the admin left it. */}
          {sections.funktioner != null && (
            <div hidden={active === "radera"}>
              <RememberedDisclosure cookie={MORE_FEATURES_COOKIE} initialOpen={moreOpen} forceOpen={toMore} title={t("sections.funktioner")} hint={t("moreHint")} id="fler-funktioner" className={toMore ? undefined : "border-t border-line pt-3"}>
                <div data-more-features className="flex flex-col gap-6">
                  {sections.funktioner}
                </div>
              </RememberedDisclosure>
            </div>
          )}
        </div>
      </div>
    </SectionNav.Provider>
  );
}
