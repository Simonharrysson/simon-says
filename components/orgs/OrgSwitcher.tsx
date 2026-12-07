"use client";

import { useTranslations } from "next-intl";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { DropdownMenu as MenuPrimitive } from "radix-ui";
import { AppLink } from "@/components/ui/AppLink";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { IconCheck, IconPlus } from "@/components/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { currentOrgId, SWITCHER_SEARCH_FROM, switchHref, type SwitcherOrg } from "@/lib/orgs/switch";
import { mayPrefetchData } from "@/lib/ui/links";
import { markPlainNav } from "@/lib/ui/plain-nav";
import { cn } from "@/lib/utils";
import { OrgMark } from "./OrgMark";

/**
 * The organisation switcher (Stripe-like): the user's orgs with their mark and type, the current
 * one checked, then "Alla organisationer" and "Skapa organisation". The top rail's Organisationer
 * and the org header's chevron open the same one. Picking an org keeps the tab (and Inställningar's
 * section) when the target has it (lib/orgs/switch.ts).
 *
 * Three shells around the same rows, chosen when it opens (never at render: no layout shift, no
 * hydration mismatch):
 * - up to 6 orgs: a DropdownMenu (arrows, type-ahead on the names, Enter, Esc; focus returns);
 * - 7 or more: a Popover with a Command (a search field first; arrows and Enter in the list);
 * - a phone (≤ 30rem): a bottom sheet (Dialog) with the Command list, never a hover menu.
 * Rows prefetch their page on intent (hover, focus, the keyboard's highlight).
 */

const OrgsContext = createContext<SwitcherOrg[]>([]);

/** The app layout's list (lib/orgs/switcher-data.ts), read once on the server. */
export function OrgSwitcherProvider({ orgs, children }: { orgs: SwitcherOrg[]; children: ReactNode }) {
  return <OrgsContext.Provider value={orgs}>{children}</OrgsContext.Provider>;
}

export const useSwitcherOrgs = () => useContext(OrgsContext);

const PHONE = "(max-width: 30rem)";
const ALL_HREF = "/orgs";
const CREATE_HREF = "/orgs#skapa";

/** Where the page is right now (Inställningar's sections change the URL with pushState). */
function here(): { pathname: string; search: string } {
  return typeof window === "undefined" ? { pathname: "", search: "" } : { pathname: window.location.pathname, search: window.location.search };
}

/** One org's row: mark and name (one kind of organisation, PR E: no type label); the current one has a check (`spoken`: and says so,
 * where the row has no aria-checked of its own). */
function OrgRowBody({ org, current, spoken = false }: { org: SwitcherOrg; current: boolean; spoken?: boolean }) {
  const t = useTranslations("common.switcher");
  return (
    <>
      <OrgMark name={org.name} src={org.iconUrl} size="xs" />
      <span className="min-w-0 flex-1 truncate">{org.name}</span>
      {current ? (
        <>
          <IconCheck size={16} aria-hidden="true" className="flex-none text-ink" />
          {spoken && <span className="sr-only">{t("current")}</span>}
        </>
      ) : (
        <span aria-hidden="true" className="size-4 flex-none" />
      )}
    </>
  );
}

const rowClass =
  "flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-left text-sm font-medium text-ink no-underline outline-none select-none hover:no-underline data-[highlighted]:bg-sunk active:scale-[0.99] motion-safe:transition-[background-color,transform] motion-safe:duration-100";

/** ≤ 6 orgs: the menu. Items are links (middle-click opens a tab), checked = the current org. */
function MenuRows({ orgs, current, onNavigate }: { orgs: SwitcherOrg[]; current: string | null; onNavigate?: () => void }) {
  const t = useTranslations("common.switcher");
  const router = useRouter();
  const from = here();
  // The menu is open (it mounts on open): someone is about to pick one of at most six orgs, so
  // each is rendered ahead with its data and the click shows it from memory.
  const hrefs = orgs.filter((o) => o.id !== current).map((o) => switchHref(o, from)).join(" ");
  // After 150 ms open (a click straight through costs nothing), at most six.
  useEffect(() => {
    const t = setTimeout(() => {
      for (const href of hrefs.split(" ").filter(mayPrefetchData).slice(0, 6)) router.prefetch(href, { kind: "full" } as Parameters<typeof router.prefetch>[1]);
    }, 150);
    return () => clearTimeout(t);
  }, [hrefs, router]);
  return (
    <>
      <MenuPrimitive.Label className="px-2 pt-1.5 pb-1 text-xs text-ink-3">{t("listLabel")}</MenuPrimitive.Label>
      <MenuPrimitive.RadioGroup value={current ?? ""}>
        {orgs.map((org) => (
          <MenuPrimitive.RadioItem key={org.id} value={org.id} textValue={org.name} asChild>
            <AppLink href={switchHref(org, from)} viewTransition={false} className={rowClass} onNavigate={onNavigate} data-org-id={org.id}>
              <OrgRowBody org={org} current={org.id === current} />
            </AppLink>
          </MenuPrimitive.RadioItem>
        ))}
      </MenuPrimitive.RadioGroup>
      <DropdownMenuSeparator />
      <MenuPrimitive.Item asChild textValue={t("all")}>
        <AppLink href={ALL_HREF} className={cn(rowClass, "min-h-10")} onNavigate={onNavigate}>
          <span aria-hidden="true" className="size-6 flex-none" />
          {t("all")}
        </AppLink>
      </MenuPrimitive.Item>
      <MenuPrimitive.Item asChild textValue={t("create")}>
        <AppLink href={CREATE_HREF} className={cn(rowClass, "min-h-10")} onNavigate={onNavigate}>
          <span aria-hidden="true" className="grid size-6 flex-none place-items-center text-ink-3">
            <IconPlus size={16} />
          </span>
          {t("create")}
        </AppLink>
      </MenuPrimitive.Item>
    </>
  );
}

/** 7+ orgs and the phone sheet: a Command list (a search field when there are many). */
function CommandRows({ orgs, current, search, onPick }: { orgs: SwitcherOrg[]; current: string | null; search: boolean; onPick: (href: string) => void }) {
  const t = useTranslations("common.switcher");
  const router = useRouter();
  const from = here();
  const hrefOf = (value: string) => {
    if (value === "__all") return ALL_HREF;
    if (value === "__create") return CREATE_HREF;
    const org = orgs.find((o) => o.id === value);
    return org ? switchHref(org, from) : null;
  };
  const warmed = useRef(new Set<string>());
  const warm = (value: string) => {
    const href = hrefOf(value);
    if (!href || warmed.current.has(href) || value.startsWith("__")) return;
    warmed.current.add(href);
    // With its data (a full prefetch, `kind` "full"), like AppLink's intent prefetch.
    router.prefetch(href, mayPrefetchData(href) ? ({ kind: "full" } as Parameters<typeof router.prefetch>[1]) : undefined);
  };
  return (
    // Without a search field the list itself takes focus (the sheet's first stop), so arrows and Enter work.
    <Command label={t("label")} loop onValueChange={warm} defaultValue={current ?? undefined} tabIndex={search ? -1 : 0}>
      {/* cmdk labels the field with the Command's label; the placeholder says what it does. */}
      {search && <CommandInput placeholder={t("search")} autoFocus />}
      <CommandList>
        <CommandEmpty>{t("empty")}</CommandEmpty>
        <CommandGroup heading={t("listLabel")}>
          {orgs.map((org) => (
            <CommandItem
              key={org.id}
              value={org.id}
              keywords={[org.name]}
              onSelect={() => onPick(hrefOf(org.id)!)}
              onPointerEnter={() => warm(org.id)}
              aria-current={org.id === current ? "true" : undefined}
              data-org-id={org.id}
              className="min-h-11"
            >
              <OrgRowBody org={org} current={org.id === current} spoken />
            </CommandItem>
          ))}
        </CommandGroup>
        {/* Not a separator element: a listbox may only hold options and groups (axe). The line is drawn. */}
        <CommandGroup forceMount className="relative mt-1 pt-1 before:absolute before:inset-x-1 before:top-0 before:h-px before:bg-line">
          <CommandItem value="__all" forceMount onSelect={() => onPick(ALL_HREF)}>
            <span aria-hidden="true" className="size-6 flex-none" />
            {t("all")}
          </CommandItem>
          <CommandItem value="__create" forceMount onSelect={() => onPick(CREATE_HREF)}>
            <span aria-hidden="true" className="grid size-6 flex-none place-items-center text-ink-3">
              <IconPlus size={16} />
            </span>
            {t("create")}
          </CommandItem>
        </CommandGroup>
      </CommandList>
    </Command>
  );
}

/**
 * The switcher around `trigger` (a button; it gets the open state for its chevron). `onNavigate`:
 * a pick is navigating (the rail slides its pill at once).
 */
export function OrgSwitcher({
  trigger,
  align = "start",
  onNavigate,
}: {
  trigger: (open: boolean) => ReactElement;
  align?: "start" | "center" | "end";
  onNavigate?: () => void;
}) {
  const orgs = useSwitcherOrgs();
  const t = useTranslations("common.switcher");
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const current = currentOrgId(pathname);
  const [menuOpen, setMenuOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const triggerRef = useRef<HTMLElement | null>(null);
  const many = orgs.length >= SWITCHER_SEARCH_FROM;

  const onOpenChange = (open: boolean) => {
    // A phone gets the sheet, decided now (the trigger is the same element at every width).
    if (open && window.matchMedia(PHONE).matches) {
      setSheetOpen(true);
      return;
    }
    setMenuOpen(open);
  };
  const pick = (href: string) => {
    setMenuOpen(false);
    setSheetOpen(false);
    onNavigate?.();
    // No view transition: switching orgs should never wait on an animation (the page rises in).
    markPlainNav(href);
    router.push(href);
  };
  const open = menuOpen || sheetOpen;
  const button = trigger(open);
  const contentLabel = { "aria-label": t("label") };

  return (
    <>
      {many ? (
        <Popover open={menuOpen} onOpenChange={onOpenChange}>
          <PopoverTrigger asChild ref={triggerRef as never}>
            {button}
          </PopoverTrigger>
          <PopoverContent align={align} className="w-[min(20rem,calc(100vw-2rem))]" {...contentLabel}>
            <CommandRows orgs={orgs} current={current} search onPick={pick} />
          </PopoverContent>
        </Popover>
      ) : (
        <DropdownMenu open={menuOpen} onOpenChange={onOpenChange} modal={false}>
          <DropdownMenuTrigger asChild ref={triggerRef as never}>
            {button}
          </DropdownMenuTrigger>
          {/* Named by its trigger (Radix: aria-labelledby). */}
          <DropdownMenuContent align={align} className="w-[min(20rem,calc(100vw-2rem))]">
            <MenuRows orgs={orgs} current={current} onNavigate={() => {
              setMenuOpen(false);
              onNavigate?.();
            }} />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <Dialog open={sheetOpen} onOpenChange={setSheetOpen}>
        <DialogContent
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            triggerRef.current?.focus();
          }}
          className={cn(
            "top-auto bottom-0 left-0 w-full max-w-none translate-x-0 translate-y-0 rounded-t-xl rounded-b-none px-2 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]",
            "data-[state=open]:zoom-in-100 data-[state=open]:slide-in-from-bottom-8",
          )}
        >
          <span aria-hidden="true" className="mx-auto mb-2 block h-1 w-10 rounded-full bg-line" />
          <DialogTitle className="px-2 pb-1 text-base font-semibold">{t("label")}</DialogTitle>
          <CommandRows orgs={orgs} current={current} search={many} onPick={pick} />
        </DialogContent>
      </Dialog>
    </>
  );
}
