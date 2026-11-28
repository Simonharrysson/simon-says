"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { setOrgModuleAction } from "@/app/(app)/orgs/settings-actions";
import { Badge } from "@/components/ui/badge";
import { ConfirmAction, type FormAction } from "@/components/ui/ConfirmAction";
import { Panel } from "@/components/ui/Panel";
import { Switch } from "@/components/ui/switch";
import { presetFor, presetOfKind, switchableModules, type OrgModules as Modules } from "@/lib/orgs/modules";
import { SaveState, useSavedValue } from "./SaveState";

// Inställningar › Funktioner (0072): the org's module switches, bare. Kunder and Vem ser vad for
// every kind, Stadgar for a förening. One panel, rows split by dividers (no box in the box). Kunder
// and Stadgar save on change (`setOrgModuleAction`); the tree changes who sees what, so it goes
// through a confirm (`setGroupsAction`, set_org_groups) that says what happens.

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
            control={
              <>
                <Badge tone={modules.tree ? "success" : "neutral"}>{t(modules.tree ? "treeOn" : "treeOff")}</Badge>
                <ConfirmAction
                  action={setTree}
                  hidden={{ orgId: org.id, on: modules.tree ? "0" : "1", from: "forening" }}
                  trigger={t(modules.tree ? "treeTurnOff" : "treeTurnOn")}
                  triggerVariant={modules.tree ? "danger-quiet" : "secondary"}
                  title={t(modules.tree ? "treeOffTitle" : "treeOnTitle")}
                  description={
                    modules.tree ? (
                      <span className="flex flex-col gap-2">
                        <span>{t("treeOffText")}</span>
                        {placed > 0 && <span className="font-medium text-ink">{t("treeOffPlaced", { count: placed })}</span>}
                      </span>
                    ) : (
                      t("treeOnText")
                    )
                  }
                  confirmLabel={t(modules.tree ? "treeTurnOff" : "treeTurnOn")}
                  confirmVariant={modules.tree ? "danger" : "primary"}
                  pendingLabel={t("saving")}
                />
              </>
            }
          />
        )}
        {shown.includes("stadgar") && (
          <Row id="stadgar" title={t("stadgar")} text={t("stadgarText")} preset={hint("stadgar")} control={<SavedSwitch orgId={org.id} module="stadgar" on={modules.stadgar} />} />
        )}
      </ul>
    </Panel>
  );
}
