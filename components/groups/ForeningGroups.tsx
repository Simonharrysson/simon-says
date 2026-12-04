import { useTranslations } from "next-intl";
import { AppLink } from "@/components/ui/AppLink";
import { IconUsers } from "@/components/ui/icons";
import { Panel } from "@/components/ui/Panel";
import type { OrgMember } from "@/lib/db/members";
import type { GroupRow } from "@/lib/foretag/tree";
import type { PersonRow } from "@/lib/groups/people";
import { settingsHref } from "@/lib/orgs/tabs";
import type { PeopleTreeActions } from "./PeopleTree";
import { PeopleTreeViews } from "./PeopleTreeViews";

// Inställningar → Medlemmar → Vem rapporterar till vem (0054, admins): a förening may organise its
// people in the Företag's tree. Whether the tree is on is decided in one place only: Funktioner ›
// "Vem ser vilka möten?" (0100). Off: one panel saying so, with a link there. On: the same tree
// editor as a Företag's Personer & grupper, and the same link.

export interface ForeningGroupsProps {
  org: { id: string; name: string; groups_enabled?: boolean };
  userId: string;
  groups: GroupRow[];
  people: PersonRow[];
  members: OrgMember[];
  actions: PeopleTreeActions;
  /** Hidden fields the tree's forms send (where a refusal comes back); Inställningar by default. */
  hidden?: Record<string, string>;
}

const HIDDEN = { from: "forening" };

export function ForeningGroups({ org, userId, groups, people, members, actions, hidden = HIDDEN }: ForeningGroupsProps) {
  const t = useTranslations("foretag.groups");
  const on = org.groups_enabled === true;

  const where = (
    <p className="text-sm text-ink-3">
      {t.rich("decideIn", {
        link: (chunks) => (
          <AppLink href={settingsHref(org.id, "funktioner")} className="text-blue underline underline-offset-[0.2em]">
            {chunks}
          </AppLink>
        ),
      })}
    </p>
  );

  if (!on) {
    return (
      <Panel title={t("title")} titleId="groups-title">
        <div className="flex flex-col gap-4" data-groups="off">
          <p className="max-w-[68ch] text-sm text-ink-2">{t("offIntro")}</p>
          <p className="flex items-start gap-2 text-sm text-ink-3">
            <IconUsers size={16} className="mt-[0.15rem] flex-none" />
            <span>{t("offNow")}</span>
          </p>
          {where}
        </div>
      </Panel>
    );
  }

  return (
    <div className="flex flex-col gap-6" data-groups="on">
      <div className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">{t("title")}</h2>
        <p className="max-w-[68ch] text-sm text-ink-2">{t("onNow")}</p>
        {where}
      </div>
      <PeopleTreeViews orgId={org.id} isAdmin userId={userId} groups={groups} people={people} members={members} actions={actions} hidden={hidden} contained />
    </div>
  );
}
