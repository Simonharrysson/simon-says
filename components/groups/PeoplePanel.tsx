import { useTranslations } from "next-intl";
import { addTreePersonAction, setCoHeadAction, setManagerAction } from "@/app/(app)/orgs/foretag-actions";
import type { OrgMember } from "@/lib/db/members";
import type { GroupRow } from "@/lib/foretag/tree";
import type { PersonRow } from "@/lib/groups/people";
import { PeopleTreeViews } from "./PeopleTreeViews";

// The Personer tab (0050; any org with the tree module, 0072): who reports to whom. Everyone reads
// it (RLS: the org's members), admins draw it. The switch itself is in Inställningar › Funktioner.

export function PeoplePanel({ orgId, isAdmin, userId, groups, people, members }: { orgId: string; isAdmin: boolean; userId: string; groups: GroupRow[]; people: PersonRow[]; members: OrgMember[] }) {
  const t = useTranslations("foretag.tree");
  return (
    <div className="flex flex-col gap-6">
      <p className="max-w-[68ch] text-sm text-ink-2">
        {t("intro")} {!isAdmin && t("readOnly")}
      </p>
      <PeopleTreeViews orgId={orgId} isAdmin={isAdmin} userId={userId} groups={groups} people={people} members={members} actions={{ setManager: setManagerAction, setCoHead: setCoHeadAction, addPerson: addTreePersonAction }} />
    </div>
  );
}
