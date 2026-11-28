import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/ui/EmptyState";
import { IconArrowRight } from "@/components/ui/icons";
import { ListRow } from "@/components/ui/ListRow";
import { Panel } from "@/components/ui/Panel";
import type { CustomerRow } from "@/lib/db/foretag";

// The Kunder tab (0050; any organisation with the Kunder module, 0072). Read as the viewer (RLS:
// admins, and members who see a meeting with the customer), with how many of their meetings each has.

export function CustomersPanel({ orgId, customers, counts }: { orgId: string; customers: CustomerRow[]; counts: Record<string, number> }) {
  const t = useTranslations("foretag.customers");
  return (
    <div className="flex flex-col gap-6">
      <p className="max-w-[68ch] text-sm text-ink-2">{t("intro")}</p>
      {customers.length === 0 ? (
        <EmptyState title={t("emptyTitle")}>
          <p>{t("emptyText")}</p>
        </EmptyState>
      ) : (
        <Panel flush title={t("title")} titleId="customers-title">
          <ul aria-labelledby="customers-title">
            {customers.map((c) => (
              <ListRow
                key={c.id}
                href={`/orgs/${orgId}/kund/${c.id}`}
                title={c.name}
                meta={
                  <>
                    {c.domain} · {t("meetings", { count: counts[c.id] ?? 0 })}
                  </>
                }
                actions={<IconArrowRight size={18} className="text-ink-3 transition-transform duration-120 ease-out group-hover/row:translate-x-[3px] group-hover/row:text-ink" />}
              />
            ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}
