"use client";

import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { setOrgAccessAction, setOrgModuleAction } from "@/app/(app)/orgs/settings-actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Panel } from "@/components/ui/Panel";
import { Switch } from "@/components/ui/switch";
import { accessChoices, accessConfirm, accessNeedsConfirm, type OrgAccess } from "@/lib/orgs/access";
import { presetFor, presetOfKind, switchableModules, type OrgModules as Modules } from "@/lib/orgs/modules";
import { noteChange } from "@/lib/ui/changes";
import { SaveState, useSavedValue } from "./SaveState";

// Inställningar › Funktioner (0072, 0100): "Vem ser vilka möten?" for every org (the one place to
// decide; the create form only asks for a name), and Stadgar for a förening (Kunder is gone, PR E).
// One panel, rows split by dividers, the choices as tinted chips (no box in the box). Both save on
// change, each after a confirm that says what it opens or narrows. A Företag keeps its kind: its choices are its tree off ("Alla ser alla möten") or on.

export interface OrgModulesProps {
  org: { id: string; name: string; kind?: string | null };
  modules: Modules;
  /** "Vem ser vilka möten?" now (lib/orgs/access.ts accessOf). */
  access: OrgAccess;
  /** On the Företag allow-list (lib/foretag/gate.ts): the "(test)" choice shows. */
  mayForetag: boolean;
  /** People placed in the tree now: the "Alla ser alla möten" confirm says how many. */
  placed: number;
  /** Members without an admin-linked name: turning the tree on asks first and says how many. */
  unplaced: number;
}

function Row({ id, title, text, preset, control }: { id: string; title: string; text: string; preset: string; control: ReactNode }) {
  return (
    <li className="flex items-start justify-between gap-6 py-4 first:pt-0 last:pb-0 max-[30rem]:flex-col max-[30rem]:gap-3" data-module={id}>
      <div className="flex min-w-0 flex-col gap-1">
        <span id={`module-${id}-title`} className="font-medium">
          {title}
        </span>
        <span id={`module-${id}-text`} className="max-w-[60ch] text-sm text-ink-2">
          {text}
        </span>
        <span className="text-xs text-ink-3">{preset}</span>
      </div>
      <div className="flex flex-none items-center gap-3">{control}</div>
    </li>
  );
}

function SavedSwitch({ orgId, module, on }: { orgId: string; module: "stadgar"; on: boolean }) {
  const saved = useSavedValue(on, async (value) => {
    const r = await setOrgModuleAction(orgId, module, value);
    return r.ok ? null : r.message;
  });
  return (
    <>
      <SaveState status={saved.status} />
      <Switch
        id={`module-${module}`}
        checked={saved.value}
        onCheckedChange={(v) => saved.change(v === true)}
        aria-labelledby={`module-${module}-title`}
        aria-describedby={`module-${module}-text`}
      />
    </>
  );
}

/** "Vem ser vilka möten?": the choices as chips; saved on change, after a confirm that says what it changes. */
function AccessRow({ orgId, company, access, mayForetag, placed, unplaced }: { orgId: string; company: boolean; access: OrgAccess; mayForetag: boolean; placed: number; unplaced: number }) {
  const t = useTranslations("org.modules.access");
  const common = useTranslations("common");
  const saved = useSavedValue(access, async (value) => {
    const r = await setOrgAccessAction(orgId, value);
    // Who sees what changed everywhere (Möten, Personer, the org list): kept pages refresh when
    // shown again (lib/ui/changes.ts). TrackWrites notes the action's POST too; this says it outright.
    if (r.ok) noteChange();
    return r.ok ? null : r.message;
  });
  // The dialog's choice; kept while it closes (its text must not flip during the exit animation).
  const [asking, setAsking] = useState<{ to: OrgAccess; open: boolean } | null>(null);
  const choices = accessChoices(company, mayForetag);
  const pick = (next: OrgAccess) => {
    if (next === saved.value) return;
    if (accessNeedsConfirm(saved.value, next)) setAsking({ to: next, open: true });
    else saved.change(next);
  };
  const close = () => setAsking((a) => (a ? { ...a, open: false } : null));
  const kind = accessConfirm(company, asking?.to ?? "alla");
  const toAlla = kind === "toAlla";
  const unplacedLine = !toAlla && saved.value === "alla" && unplaced > 0 ? <span className="font-medium text-ink">{t("unplaced", { count: unplaced })}</span> : null;
  // A narrower choice: links that no longer fit stop working; copies already in Google Docs stay.
  const narrower = (
    <>
      {unplacedLine}
      <span>{t("linksStop")}</span>
      <span>{t("docsStay")}</span>
    </>
  );
  return (
    <li className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0" data-module="access">
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <span id="module-access-title" className="font-medium">
            {t("title")}
          </span>
          <span id="module-access-text" className="max-w-[60ch] text-sm text-ink-2">
            {t(`${saved.value}Text`)}
          </span>
        </div>
        <SaveState status={saved.status} className="flex-none" />
      </div>
      {/* Tinted chips, no borders (never a box in the card). */}
      <div role="radiogroup" aria-labelledby="module-access-title" aria-describedby="module-access-text" className="flex flex-wrap gap-2">
        {choices.map((k) => (
          <label
            key={k}
            className="inline-flex min-h-10 cursor-pointer items-center rounded-full bg-sunk px-4 text-sm font-medium text-ink-2 transition-colors duration-150 ease-out hover:text-ink has-[:checked]:bg-ink has-[:checked]:text-on-ink has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink active:scale-[0.98] motion-reduce:transition-none"
          >
            <input type="radio" name="access" value={k} checked={saved.value === k} onChange={() => pick(k)} className="sr-only" />
            {t(k)}
          </label>
        ))}
      </div>
      {company && <span className="text-xs text-ink-3">{t("foretagFixed")}</span>}
      <Dialog open={asking?.open === true} onOpenChange={(open) => !open && close()}>
        <DialogContent>
          <form
            action={() => {
              if (asking) saved.change(asking.to);
              close();
            }}
          >
            <DialogBody>
              <DialogTitle>{t(`${kind}Title`)}</DialogTitle>
              <DialogDescription asChild>
                {kind === "toForetag" ? (
                  <div className="flex flex-col gap-2">
                    <span className="font-medium text-ink">{t("toForetagText")}</span>
                    <span>{t("toForetagWhat")}</span>
                    <span>{t("toForetagDefaults")}</span>
                    {narrower}
                    <span>{t("keep")}</span>
                  </div>
                ) : !toAlla ? (
                  <div className="flex flex-col gap-2">
                    <span>{t("grupperText")}</span>
                    {narrower}
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    <span className="font-medium text-ink">{t("toAllaText")}</span>
                    <span>{t("toAllaPrivate")}</span>
                    {placed > 0 && <span>{t("toAllaPlaced", { count: placed })}</span>}
                  </div>
                )}
              </DialogDescription>
            </DialogBody>
            <DialogFooter>
              <Button variant="ghost" onClick={close}>
                {common("cancel")}
              </Button>
              <Button type="submit" variant={toAlla ? "danger" : "primary"}>
                {t(`${kind}Confirm`)}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </li>
  );
}

export function OrgModules({ org, modules, access, mayForetag, placed, unplaced }: OrgModulesProps) {
  const t = useTranslations("org.modules");
  const defaults = presetFor(presetOfKind(org.kind));
  const hint = (id: keyof Modules) => t("preset", { state: t(defaults[id] ? "on" : "off") });
  const shown = switchableModules(org.kind);

  return (
    <Panel title={t("title")} titleId="modules-title">
      <p className="-mt-2 mb-4 max-w-[68ch] text-sm text-ink-3">{t("intro")}</p>
      <ul className="flex flex-col divide-y divide-line" aria-labelledby="modules-title">
        <AccessRow orgId={org.id} company={org.kind === "foretag"} access={access} mayForetag={mayForetag} placed={placed} unplaced={unplaced} />
        {shown.includes("stadgar") && (
          <Row id="stadgar" title={t("stadgar")} text={t("stadgarText")} preset={hint("stadgar")} control={<SavedSwitch orgId={org.id} module="stadgar" on={modules.stadgar} />} />
        )}
      </ul>
    </Panel>
  );
}
