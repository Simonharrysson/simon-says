import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import type { FormAction } from "@/components/ui/ConfirmAction";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field } from "@/components/ui/Field";
import { IconArrowRight, IconPlus } from "@/components/ui/icons";
import { ListRow } from "@/components/ui/ListRow";
import { PageHeader } from "@/components/ui/PageHeader";
import { Panel } from "@/components/ui/Panel";
import { SubmitButton } from "@/components/ui/SubmitButton";
import type { OrgPreset } from "@/lib/orgs/modules";
import type { Notice } from "@/lib/ui/messages";
import { NoticeBanner } from "./NoticeBanner";
import { OrgIcon } from "@/components/onboarding/OrgIcon";

export interface OrgsViewProps {
  /** Every org the user is in but the Privat space (0072): föreningar, företag and "annat". */
  orgs: { id: string; name: string; role: "admin" | "member"; kind: OrgPreset; logoUrl?: string | null }[];
  notice: Notice | null;
  createOrg: FormAction;
  /** True when the last create failed validation (?fel=invalid), to mark the field. */
  nameError?: string;
}

/**
 * /orgs: Organisationer (0072), one list, and "Skapa en organisation": a name only. Every new org
 * starts as "Alla ser alla möten"; who sees what is a setting (Inställningar › Funktioner, 0098).
 */
export function OrgsView({ orgs, notice, createOrg, nameError }: OrgsViewProps) {
  const t = useTranslations("orgs");
  return (
    <div className="mx-auto w-full px-gutter max-w-[40rem] flex flex-col gap-8">
      <PageHeader title={t("title")} meta={<p className="text-ink-2">{t("intro")}</p>} />
      <NoticeBanner notice={notice} />

      {orgs.length === 0 ? (
        <EmptyState title={t("emptyTitle")}>
          <p>{t("emptyText")}</p>
        </EmptyState>
      ) : (
        <Panel flush title={t("yours")} titleId="orgs-title">
          <ul aria-labelledby="orgs-title">
            {orgs.map((org) => (
              <ListRow
                key={org.id}
                href={`/orgs/${org.id}`}
                leading={
<OrgIcon name={org.name} src={org.logoUrl} size="sm" />
                }
                title={org.name}
                actions={
                  <>
                    {org.role === "admin" && <Badge tone="info">{t("admin")}</Badge>}
                    <IconArrowRight size={18} className="text-ink-3 transition-transform duration-120 ease-out group-hover/row:translate-x-[3px] group-hover/row:text-ink" />
                  </>
                }
              />
            ))}
          </ul>
        </Panel>
      )}

      <Panel title={t("createTitle")} titleId="create-title" id="skapa" className="scroll-mt-24">
        <form action={createOrg}>
          <div className="flex items-end gap-2 max-[30rem]:flex-col max-[30rem]:items-stretch">
            <Field
              id="org-name"
              name="name"
              label={t("name")}
              placeholder={t("namePlaceholder")}
              required
              maxLength={100}
              autoComplete="organization"
              error={nameError}
              className="min-w-0 flex-1"
            />
            <SubmitButton variant="primary" icon={<IconPlus />} pendingLabel={t("creating")}>
              {t("create")}
            </SubmitButton>
          </div>
        </form>
      </Panel>
    </div>
  );
}
