import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import type { FormAction } from "@/components/ui/ConfirmAction";
import { Field } from "@/components/ui/Field";
import { IconPlus } from "@/components/ui/icons";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Panel } from "@/components/ui/Panel";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { PlaceSelect } from "@/components/foretag/PlaceSelect";
import { parentChoices, treeRows } from "@/lib/foretag/tree";
import { cn } from "@/lib/utils";
import { asTreeRows, boxMembers, type TreePersonView } from "@/lib/groups/people";

// The people tree as a list (0062): the phone view, and "Lista" on a desktop. Who reports to whom,
// indented, never a group name. Admins choose "Rapporterar till" per person (a real form post, so it
// works before hydration) and add people; everyone else reads. The database decides every write.
// A box (0075, "Leder tillsammans"): its heads are lines next to each other at one level, each
// with "Leder tillsammans med" (a select: someone, or "Ingen" to leave).

export interface PeopleTreeActions {
  setManager: FormAction;
  addPerson: FormAction;
  /** 0075 "Leder tillsammans med" (`personId`, `with`: a person id or "" to leave). */
  setCoHead?: FormAction;
}

export interface PeopleTreeProps {
  orgId: string;
  isAdmin: boolean;
  people: TreePersonView[];
  actions: PeopleTreeActions;
  /** Hidden fields every form sends along (a förening: `from=forening`, so errors come back to Inställningar). */
  hidden?: Record<string, string>;
}

export function PeopleTree({ orgId, isAdmin, people, actions, hidden = {} }: PeopleTreeProps) {
  const t = useTranslations("foretag.tree");
  const rows = treeRows(asTreeRows(people));
  const byId = new Map(people.flatMap((p) => (p.personId ? [[p.personId, p] as const] : [])));
  const unplaced = people.filter((p) => !p.placed);
  const reports = (id: string) => people.filter((p) => p.managerId === id).length;
  // Who someone may lead together with: anyone in the tree (a box once, by its names), never themself.
  const togetherChoices = (p: TreePersonView) => [
    { value: "", label: t("leadsAlone") },
    ...rows.filter((r) => r.group.id !== p.personId || p.box).map((r) => ({ value: r.group.id, label: `${indent(r.depth)}${r.group.name}` })),
  ];
  const indent = (n: number) => " ".repeat(n);
  const choices = (personId: string | null) => {
    const allowed = personId ? parentChoices(asTreeRows(people), personId) : asTreeRows(people);
    const ok = new Set(allowed.map((g) => g.id));
    return [
      { value: "top", label: t("top") },
      { value: "none", label: t("none") },
      ...rows.filter((r) => ok.has(r.group.id)).map((r) => ({ value: r.group.id, label: `${indent(r.depth)}${r.group.name}` })),
    ];
  };

  const line = (p: TreePersonView, depth: number, underLabel = false) => {
    const value = !p.placed ? "none" : (p.managerId ?? "top");
    const mates = boxMembers(people, p.box).filter((m) => m.personId !== p.personId);
    // Someone who leads people of their own (alone) moves them first: no "Leder tillsammans med".
    const canTogether = Boolean(actions.setCoHead && p.personId && (p.box || !reports(p.personId)));
    const who: Record<string, string> = p.personId ? { personId: p.personId } : { userId: p.userId!, name: p.email?.split("@")[0] ?? p.name };
    return (
      <li
        key={p.key}
        data-person-row={p.name}
        style={{ marginInlineStart: `${Math.min(depth, 6) * 1.25}rem` }}
        className={cn("flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2", underLabel ? "pt-1" : "border-t border-line first:border-t-0")}
      >
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="font-medium wrap-anywhere">{p.name}</span>
          {p.role && <span className="text-sm text-ink-2">{p.role}</span>}
          {/* A person's invite e-mail is the admins' business (members see names). */}
          {isAdmin && p.personId && p.email && p.email !== p.name && <span className="text-sm text-ink-3 wrap-anywhere">{p.email}</span>}
          {p.you && <span className="text-sm text-ink-3">{t("youMark")}</span>}
          {p.admin && <Badge tone="info">{t("admin")}</Badge>}
          {p.personId && p.placed && !mates.length && reports(p.personId) > 0 && <span className="text-xs text-ink-3">{t("reports", { count: reports(p.personId) })}</span>}
        </span>
        {isAdmin && (
          <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <PlaceSelect
              action={actions.setManager}
              hidden={{ ...hidden, orgId, ...who }}
              name="to"
              value={value}
              options={choices(p.box ?? p.personId)}
              label={mates.length ? `${t("reportsToFor", { name: p.name })}. ${t("boxMoves", { name: p.name })}` : t("reportsToFor", { name: p.name })}
              savingLabel={t("moving")}
            />
            {canTogether && (
              <PlaceSelect
                action={actions.setCoHead!}
                hidden={{ ...hidden, orgId, personId: p.personId! }}
                name="with"
                value={p.box ?? ""}
                options={togetherChoices(p)}
                label={t("leadsWithFor", { name: p.name })}
                savingLabel={t("moving")}
              />
            )}
          </span>
        )}
      </li>
    );
  };

  return (
    <>
      <Panel title={t("title")} titleId="people-tree-title">
        {rows.length ? (
          <ol aria-labelledby="people-tree-title" className="flex flex-col">
            {rows.flatMap(({ group, depth }) => {
              const p = byId.get(group.id)!;
              // A box: every head on its own line, side by side at one level.
              if (!p.box) return [line(p, depth)];
              const members = boxMembers(people, p.box);
              return [
                <li
                  key={`box-${p.box}`}
                  data-box-label={members.map((m) => m.name).join(" · ")}
                  style={{ marginInlineStart: `${Math.min(depth, 6) * 1.25}rem` }}
                  className="border-t border-line pt-3 text-[11px] font-semibold tracking-wide text-ink-3 uppercase first:border-t-0"
                >
                  {t("together")}
                </li>,
                ...members.map((m, i) => line(m, depth, i === 0)),
              ];
            })}
          </ol>
        ) : (
          <p className="text-sm text-ink-3">{t("unplacedEmpty")}</p>
        )}
      </Panel>

      {unplaced.length > 0 && (
        <Panel title={t("unplaced")} titleId="people-unplaced-title">
          <p className="-mt-2 mb-3 text-sm text-ink-2">{t("unplacedText")}</p>
          <ul aria-labelledby="people-unplaced-title">{unplaced.map((p) => line(p, 0))}</ul>
        </Panel>
      )}

      {isAdmin && (
        <Panel title={t("addPerson")} titleId="add-person-title">
          <form action={actions.addPerson} className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="orgId" value={orgId} />
            {Object.entries(hidden).map(([name, value]) => (
              <input key={name} type="hidden" name={name} value={value} />
            ))}
            <Field id="person-name" name="name" label={t("name")} required maxLength={100} className="min-w-[12rem] flex-1" />
            <Field id="person-email" name="email" type="email" label={t("email")} maxLength={254} className="min-w-[12rem] flex-1" />
            <Field id="person-role" name="role" label={t("role")} maxLength={40} className="min-w-[10rem] flex-1" />
            <div className="flex min-w-[12rem] flex-1 flex-col gap-2">
              <Label htmlFor="person-manager">{t("reportsTo")}</Label>
              <NativeSelect id="person-manager" name="to" defaultValue="top">
                {choices(null).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <SubmitButton variant="primary" icon={<IconPlus />} pendingLabel={t("adding")} className="max-sm:w-full">
              {t("add")}
            </SubmitButton>
          </form>
        </Panel>
      )}
    </>
  );
}
