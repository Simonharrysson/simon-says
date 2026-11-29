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
import { OrgLogo, OrgLogoSlot } from "@/components/onboarding/OrgLogo";
import { LOGO_LIST_ASPECT } from "@/lib/orgs/logo";

export interface OrgsViewProps {
  /** Every org the user is in but the Privat space (0072): föreningar, företag and "annat". */
  orgs: { id: string; name: string; role: "admin" | "member"; kind: OrgPreset; logoUrl?: string | null; logoAspect?: number | null }[];
  notice: Notice | null;
  createOrg: FormAction;
  /** The kinds this user may create: a Företag only on the allow-list (lib/foretag/gate.ts). */
  kinds?: OrgPreset[];
  /** True when the last create failed validation (?fel=invalid), to mark the field. */
  nameError?: string;
}

/** /orgs: Organisationer (0072), one list with a small type label, and "Skapa en organisation". */
export function OrgsView({ orgs, notice, createOrg, kinds = ["forening", "annat"], nameError }: OrgsViewProps) {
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
                  <OrgLogoSlot>
                    <OrgLogo name={org.name} src={org.logoUrl} aspect={org.logoAspect} maxAspect={LOGO_LIST_ASPECT} size="sm" />
                  </OrgLogoSlot>
                }
                title={org.name}
                meta={<span data-org-kind={org.kind}>{t(`kinds.${org.kind}`)}</span>}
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
        <form action={createOrg} className="flex flex-col gap-6">
          {kinds.length > 1 && (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-sm font-medium">{t("kindLabel")}</legend>
              {/* Tinted chips, no borders (never a box in the card). */}
              <div className="flex flex-wrap gap-2">
                {kinds.map((k, i) => (
                  <label
                    key={k}
                    className="inline-flex min-h-10 cursor-pointer items-center rounded-full bg-sunk px-4 text-sm font-medium text-ink-2 transition-colors duration-150 ease-out hover:text-ink has-[:checked]:bg-ink has-[:checked]:text-on-ink has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink active:scale-[0.98] motion-reduce:transition-none"
                  >
                    <input type="radio" name="kind" value={k} defaultChecked={i === 0} className="sr-only" />
                    {t(`kinds.${k}`)}
                  </label>
                ))}
              </div>
              <p className="text-xs text-ink-3">{t("kindHint")}</p>
            </fieldset>
          )}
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
          <p className="text-xs text-ink-3">{t("limit")}</p>
        </form>
      </Panel>
    </div>
  );
}
