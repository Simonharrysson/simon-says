"use client";

import { useTranslations } from "next-intl";
import { useOptimistic, useState, useTransition, type ReactNode } from "react";
import { setOrgModuleAction } from "@/app/(app)/orgs/settings-actions";
import { Button } from "@/components/ui/button";
import type { FormAction } from "@/components/ui/ConfirmAction";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { Panel } from "@/components/ui/Panel";
import { Switch } from "@/components/ui/switch";
import { presetFor, presetOfKind, switchableModules, type OrgModules as Modules } from "@/lib/orgs/modules";
import { SaveState, useSavedValue } from "./SaveState";

// Inställningar › Funktioner (0072): the org's module switches, bare. Kunder and Vem ser vad for
// every kind, Stadgar for a förening. One panel, rows split by dividers (no box in the box). Kunder
// and Stadgar save on change (`setOrgModuleAction`). The tree is the same switch; turning it OFF
// changes who sees what, so it opens a confirm first (`setGroupsAction`, set_org_groups).

export interface OrgModulesProps {
  org: { id: string; name: string; kind?: string | null };
  modules: Modules;
  /** People placed in the tree now: the off confirm says how many. */
  placed: number;
  setTree: FormAction;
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

function SavedSwitch({ orgId, module, on }: { orgId: string; module: "customers" | "stadgar"; on: boolean }) {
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

/** "Vem ser vad": on at once; off only after the confirm says every non-private meeting opens. */
function TreeSwitch({ orgId, on, placed, setTree }: { orgId: string; on: boolean; placed: number; setTree: FormAction }) {
  const t = useTranslations("org.modules");
  const common = useTranslations("common");
  const [shown, setShown] = useOptimistic(on);
  const [, startTransition] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const post = (value: boolean) => {
    const form = new FormData();
    form.set("orgId", orgId);
    form.set("on", value ? "1" : "0");
    form.set("from", "forening");
    startTransition(async () => {
      setShown(value);
      await setTree(form);
    });
  };
  return (
    <>
      <Switch
        id="module-tree"
        checked={shown}
        onCheckedChange={(v) => (v ? post(true) : setConfirming(true))}
        aria-labelledby="module-tree-title"
        aria-describedby="module-tree-text"
      />
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <form
            action={() => {
              setConfirming(false);
              post(false);
            }}
          >
            <DialogBody>
              <DialogTitle>{t("treeOffTitle")}</DialogTitle>
              <DialogDescription asChild>
                <div className="flex flex-col gap-2">
                  <span className="font-medium text-ink">{t("treeOffText")}</span>
                  <span>{t("treeOffPrivate")}</span>
                  {placed > 0 && <span>{t("treeOffPlaced", { count: placed })}</span>}
                </div>
              </DialogDescription>
            </DialogBody>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setConfirming(false)}>
                {common("cancel")}
              </Button>
              <SubmitButton variant="danger">{t("treeTurnOff")}</SubmitButton>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function OrgModules({ org, modules, placed, setTree }: OrgModulesProps) {
  const t = useTranslations("org.modules");
  const preset = presetOfKind(org.kind);
  const defaults = presetFor(preset);
  const hint = (id: keyof Modules) => t(preset === "forening" ? "presetForening" : "presetTeam", { state: t(defaults[id] ? "on" : "off") });
  const shown = switchableModules(org.kind);

  return (
    <Panel title={t("title")} titleId="modules-title">
      <p className="-mt-2 mb-4 max-w-[68ch] text-sm text-ink-3">{t("intro")}</p>
      <ul className="flex flex-col divide-y divide-line" aria-labelledby="modules-title">
        {shown.includes("customers") && (
          <Row id="customers" title={t("customers")} text={t("customersText")} preset={hint("customers")} control={<SavedSwitch orgId={org.id} module="customers" on={modules.customers} />} />
        )}
        {shown.includes("tree") && (
          <Row
            id="tree"
            title={t("tree")}
            text={t("treeText")}
            preset={hint("tree")}
            control={<TreeSwitch orgId={org.id} on={modules.tree} placed={placed} setTree={setTree} />}
          />
        )}
        {shown.includes("stadgar") && (
          <Row id="stadgar" title={t("stadgar")} text={t("stadgarText")} preset={hint("stadgar")} control={<SavedSwitch orgId={org.id} module="stadgar" on={modules.stadgar} />} />
        )}
      </ul>
    </Panel>
  );
}
