import { useFormatter, useTranslations } from "next-intl";
import { Banner } from "@/components/ui/Banner";
import { ConfirmAction, type FormAction } from "@/components/ui/ConfirmAction";
import type { LogoId } from "@/components/ui/BrandLogo";
import { TOOL_NAMES } from "@/lib/mcp/clients";
import type { Audience } from "@/lib/mcp/oauth";
import type { ConnectionRow } from "@/lib/mcp/account";
import { AddAnother, ConnectPicker, ToolMark } from "./ConnectAi";

// Konto → Koppla till din AI: what is connected (each with Koppla från, shown only when there is
// something), then the chips to connect a tool (behind "Koppla en till" once something is
// connected). The call log (mcp_audit) is kept server-side only. docs/mcp.md has the steps per tool.

/** The app's mark: from the redirect URI the grant was approved for, never from the client's own name. */
const LOGO: Record<Audience, LogoId> = { claude: "claude", chatgpt: "chatgpt", cursor: "cursor", vscode: "vscode", local: "local", unknown: "unknown" };

export function AiConnections({
  connections,
  revoke,
  revokeFailed,
  mcpUrl,
}: {
  connections: ConnectionRow[];
  revoke: FormAction;
  revokeFailed?: boolean;
  /** The server's address, to paste into the tools. */
  mcpUrl: string;
}) {
  const t = useTranslations("connect");
  const format = useFormatter();
  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });
  const picker = <ConnectPicker mcpUrl={mcpUrl} />;
  const appName = (app: Audience) => (app === "local" ? t("appLocalShort") : app === "unknown" ? t("appUnknown") : TOOL_NAMES[app]);
  return (
    <div className="flex flex-col gap-6">
      <p className="text-ink-2">{t("panelIntro")}</p>
      {revokeFailed && (
        <Banner tone="warning" live={false}>
          {t("revokeFailed")}
        </Banner>
      )}
      {connections.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">{t("connectedTitle")}</h3>
          <ul aria-label={t("connectedTitle")} className="flex flex-col divide-y divide-line">
            {connections.map((c) => {
              const name = appName(c.app);
              // The name the client gave itself is its own claim: shown only when it differs.
              const claim = c.client_name.trim().toLowerCase() !== name.toLowerCase();
              return (
                <li key={c.id} className="flex flex-wrap items-center gap-3 py-3">
                  <ToolMark logo={LOGO[c.app]} className="bg-sunk" />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="font-medium">{name}</span>
                    <span className="text-sm text-ink-3 wrap-anywhere">
                      {claim && <>{t("registeredAs", { client: c.client_name })} · </>}
                      {c.last_used_at ? t("lastUsed", { date: when(c.last_used_at) }) : t("neverUsed")}
                    </span>
                  </div>
                  <ConfirmAction
                    action={revoke}
                    hidden={{ grant: c.id }}
                    trigger={t("revoke")}
                    title={t("revokeTitle", { client: c.app === "local" || c.app === "unknown" ? c.client_name : name })}
                    description={t("revokeConfirm", { client: c.app === "local" || c.app === "unknown" ? c.client_name : name })}
                    confirmLabel={t("revoke")}
                    pendingLabel={t("revoking")}
                  />
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {connections.length > 0 ? <AddAnother>{picker}</AddAnother> : picker}
    </div>
  );
}
