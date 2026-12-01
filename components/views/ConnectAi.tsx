"use client";

import { useTranslations } from "next-intl";
import { useId, useState, type ReactNode } from "react";
import { BrandLogo, type LogoId } from "@/components/ui/BrandLogo";
import { ButtonLink } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { CopyCode } from "@/components/ui/CopyCode";
import { IconChevronDown, IconPlus } from "@/components/ui/icons";
import {
  CHATGPT_URL,
  CLAUDE_CONNECTORS_URL,
  claudeCodeCommand,
  cursorInstallLink,
  genericConfig,
  geminiCommand,
  OFFICIAL_GUIDES,
  TOOL_NAMES,
  TOOLS,
  vscodeInstallLink,
  type ToolId,
} from "@/lib/mcp/clients";
import { cn } from "@/lib/utils";

// Konto → Koppla till din AI: a compact chip per AI tool (lib/mcp/clients.ts), logo and name.
// Choosing one shows its panel under the chips: one instruction line, one thing to copy or one
// install button, one follow-up line. Fallbacks (a manual config) wait behind "Manuellt". The
// chips are disclosure buttons (aria-expanded).

/** A tool's mark on a small surface tile. */
export function ToolMark({ logo, className, size = "md" }: { logo: LogoId; className?: string; size?: "sm" | "md" }) {
  return (
    <span aria-hidden="true" className={cn("grid shrink-0 place-items-center rounded-md bg-surface", size === "sm" ? "size-6" : "size-9", className)}>
      <BrandLogo id={logo} size={size === "sm" ? 16 : 20} />
    </span>
  );
}

export function useToolName() {
  const t = useTranslations("connect");
  return (tool: ToolId) => (tool === "other" ? t("tools.other.name") : TOOL_NAMES[tool]);
}

/** The chips and the chosen tool's panel. */
export function ConnectPicker({ mcpUrl }: { mcpUrl: string }) {
  const t = useTranslations("connect");
  const name = useToolName();
  const [tool, setTool] = useState<ToolId | null>("claude");
  const uid = useId();

  return (
    <div className="flex flex-col gap-4">
      <div role="group" aria-label={t("pickLabel")} className="flex flex-wrap gap-2">
        {TOOLS.map((id) => (
          <button
            key={id}
            type="button"
            aria-expanded={tool === id}
            aria-controls={`${uid}-panel`}
            // Choosing the open one again closes it.
            onClick={() => setTool((cur) => (cur === id ? null : id))}
            className={cn(
              "press inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full bg-sunk py-1.5 pr-3.5 pl-1.5 text-sm font-medium text-ink",
              "transition-[background-color,outline-color] duration-150 ease-out hover:bg-[color-mix(in_srgb,var(--surface-sunk)_92%,var(--ink))]",
              // Selected: tinted, with a ring drawn inside the chip (an outline, so it never sits on a frame).
              "aria-expanded:bg-blue-wash aria-expanded:outline-2 aria-expanded:-outline-offset-2 aria-expanded:outline-blue",
              "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
            )}
          >
            <ToolMark logo={id} size="sm" className="rounded-full" />
            {name(id)}
          </button>
        ))}
      </div>
      <div id={`${uid}-panel`}>
        {tool && (
          <div key={tool} className="animate-panel-in">
            <ToolSteps tool={tool} mcpUrl={mcpUrl} />
          </div>
        )}
      </div>
    </div>
  );
}

function ToolSteps({ tool, mcpUrl }: { tool: ToolId; mcpUrl: string }) {
  const t = useTranslations("connect");
  const name = useToolName();
  const out = (href: string) => (chunks: ReactNode) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {chunks}
      <span className="sr-only"> {t("newTab")}</span>
    </a>
  );
  const rich = {
    b: (chunks: ReactNode) => <strong className="font-semibold text-ink">{chunks}</strong>,
    link: out(tool === "chatgpt" ? CHATGPT_URL : CLAUDE_CONNECTORS_URL),
  };
  type Line = "do" | "then" | "manual";
  const line = (key: Line) => t.rich(`steps.${tool}.${key}` as Parameters<typeof t.rich>[0], rich);
  const address = <CopyCode value={mcpUrl} label={t("addressLabel")} />;

  // One copyable thing (or install buttons), and maybe a fallback behind "Manuellt".
  let main: ReactNode;
  let manual: ReactNode = null;
  switch (tool) {
    case "claude":
    case "chatgpt":
      main = address;
      break;
    case "cursor":
      main = <External href={cursorInstallLink(mcpUrl)}>{t("addToCursor")}</External>;
      manual = <CopyCode value={genericConfig(mcpUrl)} label={t("configLabel")} block />;
      break;
    case "vscode":
      main = (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <External href={vscodeInstallLink(mcpUrl)}>{t("addToVscode")}</External>
          <a href={vscodeInstallLink(mcpUrl, true)} className="text-sm">
            {t("addToVscodeInsiders")}
          </a>
        </div>
      );
      manual = address;
      break;
    case "claude-code":
      main = <CopyCode value={claudeCodeCommand(mcpUrl)} label={t("commandLabel")} />;
      break;
    case "gemini":
      main = <CopyCode value={geminiCommand(mcpUrl)} label={t("commandLabel")} />;
      break;
    case "other":
      main = address;
      manual = <CopyCode value={genericConfig(mcpUrl)} label={t("configLabel")} block />;
      break;
  }

  return (
    <section aria-label={name(tool)} className="flex max-w-[40rem] flex-col gap-3">
      <p className="text-ink-2">{line("do")}</p>
      <div className="min-w-0">{main}</div>
      <p className="text-ink-2">{line("then")}</p>
      {manual && (
        <details className="group/manual text-sm">
          <summary className="inline-flex min-h-8 cursor-pointer list-none items-center gap-1 text-ink-3 hover:text-ink [&::-webkit-details-marker]:hidden">
            {t("manual")}
            <IconChevronDown size={14} className="transition-[rotate] duration-(--dur-press) group-open/manual:rotate-180" />
          </summary>
          <div className="flex flex-col gap-2 pt-2">
            <p className="text-ink-2">{line("manual")}</p>
            {manual}
          </div>
        </details>
      )}
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-3">
        <span>{t("tryIt")}</span>
        {OFFICIAL_GUIDES[tool] && (
          <a href={OFFICIAL_GUIDES[tool]} target="_blank" rel="noopener noreferrer" className="text-ink-3">
            {tool === "other" ? t("mcpGuide") : t("officialGuide", { tool: name(tool) })}
            <span aria-hidden="true"> ↗</span>
            <span className="sr-only"> {t("newTab")}</span>
          </a>
        )}
      </p>
    </section>
  );
}

/** A one-click install link: it opens the app itself (cursor:, vscode:). */
function External({ href, children }: { href: string; children: ReactNode }) {
  return (
    <ButtonLink href={href} variant="primary" icon={<IconPlus size={16} />}>
      {children}
    </ButtonLink>
  );
}

/** "Koppla en till": when something is connected, the tiles wait behind this. */
export function AddAnother({ children }: { children: ReactNode }) {
  const t = useTranslations("connect");
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="group/add flex flex-col">
      <div>
        <CollapsibleTrigger className="press -mx-2 inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-md px-2 text-sm font-medium text-ink hover:bg-sunk focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
          <IconPlus size={16} />
          {t("addAnother")}
          <IconChevronDown size={16} className="text-ink-3 transition-[rotate] duration-(--dur-press) [transition-timing-function:var(--ease-press)] group-data-[state=open]/add:rotate-180" />
        </CollapsibleTrigger>
      </div>
      {/* The animated grid is a child: Radix zeroes the content node's transition around a toggle. */}
      <CollapsibleContent forceMount>
        <div className="grid grid-rows-[0fr] invisible transition-[grid-template-rows,visibility] duration-(--dur-press) [transition-timing-function:var(--ease-press)] group-data-[state=open]/add:visible group-data-[state=open]/add:grid-rows-[1fr]">
          <div className="min-h-0 overflow-hidden">
            <div className="-m-1 p-1 pt-5">{children}</div>
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
