"use client";

import { useLocale, useTranslations } from "next-intl";
import { useId, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from "react";
import { Banner } from "@/components/ui/Banner";
import { Button, ButtonLink, Spinner } from "@/components/ui/button";
import { ConfirmAction, type FormAction } from "@/components/ui/ConfirmAction";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { CopyField } from "@/components/ui/CopyField";
import { EmptyState } from "@/components/ui/EmptyState";
import { Check, Field, hintClass } from "@/components/ui/Field";
import { IconCheck, IconChevronDown, IconFolder, IconLink, IconPencil, IconPlus, IconTrash, IconUser, IconX } from "@/components/ui/icons";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { stepCopy, stepIdsFor, type GuideContext, type StepId } from "@/lib/onboarding/steps";
import type { DriveAccountView } from "@/lib/google/drive-account-rules";
import { LOGO_TYPES } from "@/lib/orgs/logo";
import { formatDateTime } from "@/lib/format";
import type { InviteRow } from "@/lib/invites/rules";
import type { BoardRow } from "@/lib/people/board";
import { cn } from "@/lib/utils";
import { IconEditor, type IconEditorProps } from "./IconEditor";
import { OrgIcon } from "./OrgIcon";
import { DriveMark } from "./DocPlaceTiles";
import { OrgProfileFields } from "@/components/views/OrgProfileForm";
import type { ProfileErrors, ProfileField, ProfileInput } from "@/lib/orgs/profile";

// Kom igång's six steps and the end, presentational (no fetching): the container
// (Onboarding.tsx) and the /design gallery give them data and callbacks.


/** A quiet sentence under an action: what happened (polite live region). */
function Note({ children, tone = "neutral" }: { children?: ReactNode; tone?: "neutral" | "danger" | "success" }) {
  return (
    <p className={cn("min-h-5 text-sm", tone === "danger" ? "text-red" : tone === "success" ? "text-green" : "text-ink-3")} aria-live="polite">
      {children}
    </p>
  );
}

// ---------------------------------------------------------------------------------------------
// 1. Namn och logga

export interface LogoStepProps {
  orgName: string;
  logoUrl: string | null;
  busy?: boolean;
  message?: { text: string; tone: "neutral" | "danger" | "success" } | null;
  /** A picked or dropped file: opens "Redigera ikon" on it (nothing is saved before Spara). */
  onFile: (file: File) => void;
  /** "Redigera ikon": re-opens the editor on the original with the last crop. */
  onEdit?: () => void;
  onRemove: () => void;
  /** The editor dialog (the container owns its state). */
  editor?: IconEditorProps;
  name: string;
  onName: (name: string) => void;
  nameError?: string;
  /** "Om oss" and links (todo #13, optional): shown behind a quiet disclosure until opened or set. */
  profile?: ProfileInput;
  onProfile?: (field: keyof ProfileInput, text: string) => void;
  profileErrors?: ProfileErrors;
  /** Inställningar → Föreningen: Om oss and the links always shown (no disclosure). */
  profileOpen?: boolean;
  /** Företag: the name has its own form, so no name field here. */
  hideName?: boolean;
  /** "Namn" instead of "Föreningens namn" (Kom igång's teamet wording, 0073). */
  team?: boolean;
  /** The name field's label in the org's own word (Inställningar: "Företagets namn"). */
  nameLabel?: string;
  /** Företag: its own hint under the logo, and only some of the profile fields with their own legend. */
  logoHint?: string;
  profileFields?: ProfileField[];
  profileLegend?: string;
  profileIntro?: string;
}

export function LogoStep(p: LogoStepProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const t = useTranslations("onboarding.logo");
  const [over, setOver] = useState(false);
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) p.onFile(file);
  };
  return (
    <div className="flex flex-col gap-8">
      {!p.hideName && (
        <Field
          id={`${id}-name`}
          label={p.nameLabel ?? t(p.team ? "orgNameTeam" : "orgName")}
          value={p.name}
          maxLength={100}
          autoComplete="organization"
          onChange={(e) => p.onName(e.target.value)}
          error={p.nameError}
        />
      )}
      <div className="flex flex-col gap-3">
        <span className="text-sm font-medium">{t("label")}</span>
        <div className="flex items-center gap-6 max-[30rem]:flex-col max-[30rem]:items-start">
          <button
            type="button"
            onClick={() => input.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={drop}
            disabled={p.busy}
            aria-describedby={`${id}-hint`}
            className={cn(
              // A fixed square (no layout shift); no frame: a quiet tint until there is an icon.
              "group relative grid size-28 flex-none cursor-pointer place-items-center rounded-[24px] transition-[background-color,transform] duration-200 ease-out hover:scale-[1.02] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus motion-reduce:transition-none",
              !p.logoUrl && "bg-sunk hover:bg-[color-mix(in_srgb,var(--surface-sunk),var(--ink)_6%)]",
              over && "scale-[1.04] bg-blue-wash",
            )}
          >
            {p.logoUrl ? (
              <OrgIcon name={p.orgName} src={p.logoUrl} size="lg" />
            ) : (
              <span className="flex flex-col items-center gap-2 px-3 text-center text-xs text-ink-3">
                <OrgIcon name={p.orgName} size="md" className="bg-surface" />
                {t("drop")}
              </span>
            )}
            {p.busy && (
              <span className="absolute inset-0 grid place-items-center rounded-[24px] bg-surface/80">
                <Spinner className="text-xl text-ink-2" />
              </span>
            )}
            <span className="sr-only">{p.logoUrl ? t("change") : t("upload")}</span>
          </button>
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => input.current?.click()} loading={p.busy}>
                {p.logoUrl ? t("changeImage") : t("upload")}
              </Button>
              {p.logoUrl && p.onEdit && !p.busy && (
                <Button variant="secondary" onClick={p.onEdit} icon={<IconPencil size={16} />}>
                  {t("edit")}
                </Button>
              )}
              {p.logoUrl && !p.busy && (
                <Button variant="ghost" onClick={p.onRemove}>
                  {t("remove")}
                </Button>
              )}
            </div>
            <p id={`${id}-hint`} className={cn(hintClass, "max-w-[22rem]")}>
              {p.logoHint ?? t("hint")}
            </p>
          </div>
        </div>
        <input
          ref={input}
          type="file"
          accept={LOGO_TYPES.join(",")}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) p.onFile(file);
          }}
        />
        <Note tone={p.message?.tone}>{p.message?.text}</Note>
        {p.editor && <IconEditor {...p.editor} />}
      </div>
      {p.profile && p.onProfile && (
        <ProfileSection
          value={p.profile}
          onChange={p.onProfile}
          errors={p.profileErrors}
          alwaysOpen={p.profileOpen}
          fields={p.profileFields}
          legend={p.profileLegend}
          intro={p.profileIntro}
          team={p.team}
        />
      )}
    </div>
  );
}

function ProfileSection({
  value,
  onChange,
  errors,
  alwaysOpen,
  fields,
  legend,
  intro,
  team,
}: {
  value: ProfileInput;
  onChange: (field: keyof ProfileInput, text: string) => void;
  errors?: ProfileErrors;
  alwaysOpen?: boolean;
  fields?: ProfileField[];
  legend?: string;
  intro?: string;
  team?: boolean;
}) {
  const pt = useTranslations("profile");
  const id = useId();
  if (alwaysOpen) {
    return (
      <fieldset className="flex flex-col gap-4 border-t border-line pt-6">
        <legend className="float-left mb-1 font-medium">{legend ?? pt("legend")}</legend>
        <p className={cn(hintClass, "clear-left -mt-2 max-w-[40rem]")}>{intro ?? pt("intro")}</p>
        <OrgProfileFields value={value} onChange={onChange} errors={errors} fields={fields} team={team} />
      </fieldset>
    );
  }
  return <ProfileDisclosure value={value} onChange={onChange} errors={errors} id={id} />;
}

function ProfileDisclosure({ value, onChange, errors, id }: { value: ProfileInput; onChange: (field: keyof ProfileInput, text: string) => void; errors?: ProfileErrors; id: string }) {
  const pt = useTranslations("profile");
  const [open, setOpen] = useState(() => Object.values(value).some((v) => v.trim()) || Boolean(errors && Object.values(errors).some(Boolean)));
  const shown = open || Boolean(errors && Object.values(errors).some(Boolean));
  return (
    <div className="flex flex-col gap-4 border-t border-line pt-6">
      <button
        type="button"
        className="-mx-2 inline-flex min-h-10 items-center gap-2 self-start rounded-md px-2 text-sm font-medium text-ink hover:bg-sunk max-md:min-h-11"
        aria-expanded={shown}
        aria-controls={`${id}-profile`}
        onClick={() => setOpen((o) => !o)}
      >
        <IconChevronDown size={16} className={cn("transition-transform duration-200 ease-out", !shown && "-rotate-90")} />
        {pt("onboardingToggle")}
      </button>
      <div id={`${id}-profile`} hidden={!shown}>
        <p className={cn(hintClass, "mb-4 max-w-[40rem]")}>{pt("onboardingHint")}</p>
        <OrgProfileFields value={value} onChange={onChange} errors={errors} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// 2. Styrelsen

export interface BoardInput {
  name: string;
  role: string;
  email: string;
}

export type FormError = string | { message: string; editPersonId?: string } | null;
const errText = (e: FormError) => (e === null ? null : typeof e === "string" ? e : e.message);

export interface BoardStepProps {
  orgName: string;
  rows: BoardRow[];
  inviteUrl: string;
  /** Each returns an error sentence, or null when it worked. */
  /** An error sentence; `editPersonId` when the name is already on the list (offer to edit it). */
  onAdd: (input: BoardInput, memberUserId?: string) => Promise<FormError>;
  onUpdate: (personId: string, input: BoardInput) => Promise<string | null>;
  onRemove: (personId: string) => Promise<string | null>;
  /** The signed-in admin's own e-mail, to say "du" on their row. */
  myEmail?: string | null;
  /** Invites sent by e-mail (0038): each invited person's row says how theirs went. */
  invites?: InviteRow[];
  /** "Bjud in via mejl" (`InviteByEmail`), under the list when someone has an e-mail. */
  inviteEmail?: ReactNode;
  /**
   * The förening page's Inställningar (one board list): per member user id, the account controls
   * (make/remove admin, step down, remove from the förening, leave). A row with an account then
   * also offers those (the trash still deletes only the name and role, after a confirm).
   */
  memberControls?: Record<string, ReactNode>;
  /** Under "Dela länk": e.g. Inställningar's "Skapa ny länk". */
  linkActions?: ReactNode;
  /** Sends the invite e-mail to a person's address from their row; an error sentence, or null. */
  onInvite?: (email: string) => Promise<string | null>;
  /** "Teamet" wording instead of "styrelsen" (the guide's preset, 0073). */
  team?: boolean;
  /** "Det stämmer inte" on a "Nyss kopplad" row (0051): unlinks a member's self link. */
  onUndoSelfLink?: (personId: string) => Promise<string | null>;
  /** The signed-in admin's Google name: prefills "Lägg till namn" on their own unnamed row. */
  myName?: string | null;
}

export function BoardStep(p: BoardStepProps) {
  const id = useId();
  const [editing, setEditing] = useState<string | null>(null);
  const t = useTranslations("onboarding.board");
  return (
    <div className="flex flex-col gap-6">
      <datalist id={`${id}-roles`}>
        {(t.raw("roles") as string[]).map((r) => (
          <option key={r} value={r} />
        ))}
      </datalist>
      {p.rows.length === 0 ? (
        <EmptyState title={t(p.team ? "emptyTitleTeam" : "emptyTitle")}>
          <p>{t("emptyText")}</p>
        </EmptyState>
      ) : (
        <ul className="flex flex-col rounded-lg bg-surface shadow-panel in-card:-mx-6 in-card:bg-transparent in-card:shadow-none" aria-label={t(p.team ? "listLabelTeam" : "listLabel")}>
          {p.rows.map((row) => {
            const key = row.personId ?? `m:${row.member?.userId}`;
            const me = Boolean(p.myEmail && (row.member?.email ?? "").toLowerCase() === p.myEmail);
            return (
              <li key={key} className="border-t border-line first:border-t-0">
                {editing === key ? (
                  <PersonForm
                    uid={`${id}-${key}`}
                    rolesList={`${id}-roles`}
                    initial={{ name: row.name ?? (me && !row.personId ? (p.myName ?? "") : ""), role: row.role ?? "", email: row.personId ? (row.email ?? "") : "" }}
                    emailLocked={!row.personId}
                    submitLabel={row.personId ? t("save") : t("add")}
                    onCancel={() => setEditing(null)}
                    onSubmit={async (input) => {
                      const err = row.personId ? await p.onUpdate(row.personId, input) : await p.onAdd(input, row.member?.userId);
                      if (!err) setEditing(null);
                      return err;
                    }}
                    onEditExisting={setEditing}
                  />
                ) : (
                  <BoardRowView
                    row={row}
                    invite={p.invites?.find((i) => i.email === row.email?.toLowerCase())}
                    me={me}
                    onEdit={() => setEditing(key)}
                    onRemove={row.personId ? () => p.onRemove(row.personId!) : undefined}
                    controls={row.member ? p.memberControls?.[row.member.userId] : undefined}
                    onInvite={p.onInvite}
                    onUndoSelfLink={row.personId && row.selfLinkedAt && p.onUndoSelfLink ? () => p.onUndoSelfLink!(row.personId!) : undefined}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-col gap-3 rounded-lg border border-dashed border-rail p-4 in-card:border-0 in-card:bg-sunk/60">
        <span className="text-sm font-medium">{t("addSomeone")}</span>
        <PersonForm uid={`${id}-new`} rolesList={`${id}-roles`} initial={{ name: "", role: "", email: "" }} submitLabel={t("add")} onSubmit={(input) => p.onAdd(input)} onEditExisting={setEditing} resetOnSuccess />
      </div>

      <InviteArea inviteUrl={p.inviteUrl} inviteEmail={p.inviteEmail} linkActions={p.linkActions} team={p.team} />
    </div>
  );
}

/**
 * Under the board list: the other two ways in, folded so the list stays the one place. "Bjud in
 * via mejl" (several addresses at once, the e-mail's preview, every invite sent) and "Dela länk"
 * (the invite link to pass on). Someone on the list gets theirs from their own row.
 */
function InviteArea({ inviteUrl, inviteEmail, linkActions, team }: { inviteUrl: string; inviteEmail?: ReactNode; linkActions?: ReactNode; team?: boolean }) {
  const t = useTranslations("onboarding.board");
  const id = useId();
  const [mail, setMail] = useState(false);
  const [link, setLink] = useState(false);
  const mailShown = mail;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {inviteEmail && (
          <Button variant="secondary" size="sm" icon={<IconChevronDown size={16} className={cn("transition-transform duration-200 ease-out", !mailShown && "-rotate-90")} />} aria-expanded={mailShown} aria-controls={`${id}-mail`} onClick={() => setMail(!mailShown)}>
            {t("inviteByEmail")}
          </Button>
        )}
        <Button variant="ghost" size="sm" icon={<IconLink size={16} />} aria-expanded={link} aria-controls={`${id}-link`} onClick={() => setLink(!link)}>
          {t("shareLink")}
        </Button>
      </div>
      {inviteEmail && mailShown && (
        <section id={`${id}-mail`} aria-labelledby={`${id}-mail-h`} className="flex flex-col gap-3 rounded-lg bg-surface p-4 shadow-panel animate-notice-in in-card:bg-sunk/60 in-card:shadow-none">
          <h3 id={`${id}-mail-h`} className="text-sm font-semibold">
            {t("inviteByEmail")}
          </h3>
          <p className="text-sm text-ink-2">{t("inviteText")}</p>
          {inviteEmail}
        </section>
      )}
      {link && (
        <div id={`${id}-link`} className="flex flex-col gap-3 rounded-lg bg-surface p-4 shadow-panel animate-notice-in in-card:bg-sunk/60 in-card:shadow-none">
          <p className="text-sm text-ink-2">{t(team ? "shareTextTeam" : "shareText")}</p>
          <CopyField id={`${id}-invite`} value={inviteUrl} label={t("inviteLink")} />
          {linkActions && <div>{linkActions}</div>}
        </div>
      )}
    </div>
  );
}

function StatusLine({ row, me, invite }: { row: BoardRow; me: boolean; invite?: InviteRow }): ReactNode {
  const t = useTranslations("onboarding.board");
  const statuses = useTranslations("invites.status");
  const locale = useLocale();
  if (row.status === "account") {
    return (
      <>
        <span className="text-green">{t("hasAccount")}</span>
        {row.member?.email && <span className="wrap-anywhere"> · {row.member.email}</span>}
        {me && t("you")}
        {row.member?.role === "admin" && t("admin")}
      </>
    );
  }
  if (row.status === "invited") {
    const sent = invite?.lastSentAt ?? invite?.acceptedAt;
    return (
      <span className="wrap-anywhere">
        {row.email}
        {invite
          ? `${t("invite", { status: statuses(invite.status).toLowerCase() })}${sent ? ` ${formatDateTime(sent, locale)}` : ""}`
          : t("noInvite")}
      </span>
    );
  }
  return t("nameOnly");
}

function BoardRowView({
  row,
  me,
  invite,
  onEdit,
  onRemove,
  controls,
  onInvite,
  onUndoSelfLink,
}: {
  row: BoardRow;
  me: boolean;
  invite?: InviteRow;
  onEdit: () => void;
  onRemove?: () => Promise<string | null>;
  onInvite?: (email: string) => Promise<string | null>;
  /** Account controls (the förening page's Inställningar), under the status line. */
  controls?: ReactNode;
  onUndoSelfLink?: () => Promise<string | null>;
}) {
  const t = useTranslations("onboarding.board");
  const orgT = useTranslations("org");
  const [removing, setRemoving] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locale = useLocale();
  const display = row.name ?? row.email ?? t("unknown");
  const canInvite = Boolean(onInvite && row.status === "invited" && row.email && !invite);
  return (
    <div className="flex flex-col gap-1 px-4 py-3 in-card:px-6">
      <div className="grid min-h-11 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3">
        <span className="mt-0.5 grid size-9 flex-none place-items-center rounded-full bg-sunk text-sm font-medium text-ink-2" aria-hidden="true">
          {(row.name ?? "?").trim().charAt(0).toUpperCase()}
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="font-medium wrap-anywhere">
            {row.name ?? <span className="text-ink-3">{t("noName")}</span>}
            {row.role && <span className="font-normal text-ink-2"> · {row.role}</span>}
          </span>
          <span className="text-sm text-ink-3">
            <StatusLine row={row} me={me} invite={invite} />
          </span>
          {row.selfLinkedAt && onUndoSelfLink && (
            <span className="mt-1 flex flex-wrap items-center gap-x-2 text-sm">
              <span className="text-ink-2">{t("selfLinked", { when: formatDateTime(row.selfLinkedAt, locale) })}</span>
              <Button
                variant="ghost"
                size="sm"
                loading={undoing}
                aria-label={t("undoSelfLinkLabel", { name: display })}
                onClick={async () => {
                  setUndoing(true);
                  setError(await onUndoSelfLink());
                  setUndoing(false);
                }}
              >
                {t("undoSelfLink")}
              </Button>
            </span>
          )}
          {canInvite && (
            <span className="mt-2">
              <Button
                variant="secondary"
                size="sm"
                loading={inviting}
                onClick={async () => {
                  setInviting(true);
                  setError(await onInvite!(row.email!));
                  setInviting(false);
                }}
              >
                {t("sendInvite")}
              </Button>
            </span>
          )}
          {controls && <span className="mt-1 -ml-3 flex flex-wrap items-center gap-1">{controls}</span>}
          {!row.personId && (
            <span className="mt-2">
              <Button variant="secondary" size="sm" icon={<IconPlus size={16} />} onClick={onEdit}>
                {t("addName")}
              </Button>
            </span>
          )}
        </span>
        <span className="flex items-center gap-1">
          {row.personId && (
            <Button variant="ghost" size="sm" icon={<IconPencil size={16} />} iconOnly onClick={onEdit}>
              {t("edit", { name: display })}
            </Button>
          )}
          {onRemove && controls ? (
            // A row with an account (the förening page): deletes the name and role only, asked
            // first as the people list did; the account goes with "Ta bort" among the controls.
            <ConfirmAction
              action={async () => {
                setError(await onRemove());
              }}
              hidden={{}}
              trigger={t("remove", { name: display })}
              triggerIcon={<IconTrash size={16} />}
              triggerIconOnly
              triggerVariant="danger-ghost"
              title={orgT("removePersonTitle", { name: display })}
              description={orgT("removePersonText")}
              confirmLabel={orgT("remove")}
              pendingLabel={orgT("removing")}
            />
          ) : onRemove && (
            <Button
              variant="danger-ghost"
              size="sm"
              iconOnly
              icon={<IconTrash size={16} />}
              loading={removing}
              onClick={async () => {
                setRemoving(true);
                setError(await onRemove());
                setRemoving(false);
              }}
            >
              {t("remove", { name: display })}
            </Button>
          )}
        </span>
      </div>
      {error && <Note tone="danger">{error}</Note>}
    </div>
  );
}

function PersonForm({
  uid,
  rolesList,
  initial,
  submitLabel,
  onSubmit,
  onCancel,
  resetOnSuccess,
  emailLocked,
  onEditExisting,
}: {
  uid: string;
  rolesList: string;
  initial: BoardInput;
  submitLabel: string;
  onSubmit: (input: BoardInput) => Promise<FormError>;
  /** Opens the existing person's row (a duplicate name). */
  onEditExisting?: (personId: string) => void;
  onCancel?: () => void;
  resetOnSuccess?: boolean;
  emailLocked?: boolean;
}) {
  const t = useTranslations("onboarding.board");
  const common = useTranslations("common");
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FormError>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const existing = error && typeof error === "object" ? error.editPersonId : undefined;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!v.name.trim()) {
      setError(t("nameRequired"));
      nameRef.current?.focus();
      return;
    }
    setBusy(true);
    const err = await onSubmit(v);
    setBusy(false);
    setError(err);
    if (!err && resetOnSuccess) {
      setV({ name: "", role: "", email: "" });
      nameRef.current?.focus();
    }
  };
  return (
    <form onSubmit={submit} className={cn("flex flex-col gap-3", onCancel && "bg-board px-4 py-4 in-card:px-6")} noValidate>
      <div className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-3 max-[36rem]:grid-cols-1">
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${uid}-name`}>{t("name")}</Label>
          <Input ref={nameRef} id={`${uid}-name`} value={v.name} maxLength={100} placeholder={t("namePlaceholder")} autoComplete="off" onChange={(e) => setV({ ...v, name: e.target.value })} />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${uid}-role`}>{t("role")}</Label>
          <Input id={`${uid}-role`} value={v.role} maxLength={40} placeholder={t("rolePlaceholder")} list={rolesList} autoComplete="off" onChange={(e) => setV({ ...v, role: e.target.value })} />
        </div>
      </div>
      {!emailLocked && (
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${uid}-email`}>
            {t("email")} <span className="font-normal text-ink-3">{t("emailOptional")}</span>
          </Label>
          <Input id={`${uid}-email`} type="email" inputMode="email" value={v.email} maxLength={254} placeholder="anna@example.com" autoComplete="off" onChange={(e) => setV({ ...v, email: e.target.value })} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant={onCancel ? "primary" : "secondary"} icon={onCancel ? <IconCheck size={18} /> : <IconPlus size={18} />} loading={busy}>
          {submitLabel}
        </Button>
        {onCancel && (
          <Button variant="ghost" icon={<IconX size={18} />} onClick={onCancel} disabled={busy}>
            {common("cancel")}
          </Button>
        )}
      </div>
      {error && (
        <div className="flex flex-wrap items-center gap-2">
          <Note tone="danger">{errText(error)}</Note>
          {existing && onEditExisting && (
            <Button variant="secondary" size="sm" icon={<IconPencil size={16} />} onClick={() => onEditExisting(existing)}>
              {t("editExisting", { name: v.name.trim() })}
            </Button>
          )}
        </div>
      )}
    </form>
  );
}

// ---------------------------------------------------------------------------------------------
// 3. Mötesmapp

/** The förening's own Drive account in the folder card (0070); admins only. */
export interface FolderDriveAccount {
  /** Null: none connected (the starter's own Drive, as before). */
  view: DriveAccountView | null;
  /** "Använd ett annat Google-konto" / "Byt konto" / "Förnya": Google's consent (a server action). */
  connect: FormAction;
  /** "Koppla från" (a server action). */
  disconnect: FormAction;
  orgId: string;
  /** Where the consent returns. */
  from: "kom-igang" | "installningar";
  /** `?drivekonto=` after the consent or the disconnect. */
  result?: DriveAccountResult | null;
  /** Shares of deleted accounts on the förening account's Docs still waiting for that account (0070). */
  stuckShares?: number;
  /** Doc access that could not be removed because its owner's Google grant lapsed (0077), per owner. */
  stuckOwners?: { email: string; count: number }[];
}

export type DriveAccountResult = "ok" | "nej" | "fel" | "bort";

export interface FolderStepProps {
  /** "Teamet" wording instead of "styrelsen" (the guide's preset, 0073). */
  team?: boolean;
  /** The org's name: the automatic documents' folder is "Simon Says – <name>". */
  orgName?: string;
  folderName: string | null;
  folderSet: boolean;
  pickerEnabled: boolean;
  busy?: boolean;
  message?: string | null;
  onPick: () => void;
  /** False until the page is hydrated: the pick buttons stay disabled (a press before then is lost). */
  pickReady?: boolean;
  drive?: FolderDriveAccount;
}

/** One form posting the förening and where to return (connect / renew / switch). */
function DriveConnectForm({ drive, label, variant }: { drive: FolderDriveAccount; label: string; variant: "secondary" | "ghost" }) {
  return (
    <form action={drive.connect}>
      <input type="hidden" name="orgId" value={drive.orgId} />
      <input type="hidden" name="from" value={drive.from} />
      <SubmitButton variant={variant} size="sm" icon={<IconUser size={16} />}>
        {label}
      </SubmitButton>
    </form>
  );
}

/**
 * The automatic documents (no folder to choose): what happens, in two lines, with Drive's mark.
 * A tinted panel, never a frame (it sits in cards too).
 */
export function AutoDocs({ title, text, className }: { title: string; text: string; className?: string }) {
  return (
    <div className={cn("flex max-w-[34rem] items-start gap-4 rounded-lg bg-surface p-4 shadow-panel in-card:bg-sunk/60 in-card:shadow-none", className)}>
      <span className="grid size-11 flex-none place-items-center rounded-md bg-sunk in-card:bg-surface">
        <DriveMark size={24} />
      </span>
      <span className="flex flex-col gap-1">
        <span className="font-medium">{title}</span>
        <span className="text-sm text-ink-2">{text}</span>
      </span>
    </div>
  );
}

export function FolderStep(p: FolderStepProps) {
  const t = useTranslations("onboarding.folder");
  const account = p.drive?.view ?? null;
  // The Picker shows the förening's account only to the admin who connected it: someone else picking
  // in their own Drive would take the folder away from the account.
  const canPick = p.pickerEnabled && (!account || (account.mine && !account.lost));
  const result = p.drive?.result ?? null;
  const locale = useLocale();
  const stuck = p.drive?.stuckShares ?? 0;
  return (
    <div className="flex flex-col gap-6">
      {account?.replaced && (
        <Banner tone="info" live={false}>
          {account.replaced.byName
            ? t("account.replaced", { name: account.replaced.byName, email: account.replaced.email, date: formatDateTime(account.replaced.at, locale) })
            : t("account.replacedNoName", { email: account.replaced.email, date: formatDateTime(account.replaced.at, locale) })}
        </Banner>
      )}
      {stuck > 0 && (
        <Banner tone="warning" live={false} title={t("account.stuckTitle", { count: stuck })}>
          {t("account.stuckText", { count: stuck })}
        </Banner>
      )}
      {(p.drive?.stuckOwners ?? []).map((o) => (
        <Banner key={o.email} tone="neutral" live={false}>
          {t("stuckOwner", { count: o.count, email: o.email })}
        </Banner>
      ))}
      {result && (
        <Banner tone={result === "ok" || result === "bort" ? "success" : result === "fel" ? "danger" : "warning"}>{t(`account.result.${result}`)}</Banner>
      )}
      {account?.lost && p.drive && (
        <Banner tone="warning" title={t("account.lostTitle")} action={<DriveConnectForm drive={p.drive} label={t("account.renew")} variant="secondary" />}>
          {t("account.lostText", { email: account.email })}
        </Banner>
      )}
      {p.folderSet ? (
        <div className="flex items-center gap-4 rounded-lg bg-surface p-4 shadow-panel in-card:bg-sunk/60 in-card:shadow-none">
          <span className="grid size-11 flex-none place-items-center rounded-md bg-sunk text-ink-2 in-card:bg-surface">
            <IconFolder size={22} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="font-medium wrap-anywhere">{p.folderName ?? t("fallbackName")}</span>
            {account && !account.lost && !account.folderPicked ? (
              <span className="text-sm text-ink-3 wrap-anywhere">{account.mine ? t("account.pickInAccount", { email: account.email }) : t("account.otherAdmin")}</span>
            ) : (
              <span className="text-sm text-green">{t("chosen")}</span>
            )}
          </span>
          {canPick && (
            <Button variant={account && !account.folderPicked ? "secondary" : "ghost"} size="sm" onClick={p.onPick} loading={p.busy} disabled={p.pickReady === false}>
              {account && !account.folderPicked ? t("pickShort") : t("change")}
            </Button>
          )}
        </div>
      ) : (
        // No folder: the automatic default (a Doc in the starter's Drive, shared with whoever may
        // see the meeting), with a shared folder as the quiet second choice.
        <>
          <AutoDocs title={t("autoTitle")} text={t(p.team ? "autoTextTeam" : "autoText", { org: p.orgName ?? "" })} />
          {p.pickerEnabled && (
            <div className="flex flex-col items-start gap-3">
              <div className="flex flex-col gap-1">
                <p className="text-sm font-medium">{t(p.team ? "sharedTitleTeam" : "sharedTitle")}</p>
                <p className="max-w-[34rem] text-sm text-ink-3">{account && !account.mine ? t("account.otherAdmin") : t(p.team ? "sharedTextTeam" : "sharedText")}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {canPick && (
                  <Button variant="secondary" icon={<IconFolder size={18} />} onClick={p.onPick} loading={p.busy} disabled={p.pickReady === false}>
                    {account ? t("pickIn", { email: account.email }) : t("pick")}
                  </Button>
                )}
                {p.drive && !account && <DriveConnectForm drive={p.drive} label={t("account.other")} variant="ghost" />}
              </div>
            </div>
          )}
        </>
      )}
      {p.drive && p.pickerEnabled && (account ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <span className="flex min-w-48 flex-1 items-center gap-2 text-ink-2">
            <span className="flex-none" aria-hidden="true">
              <IconUser size={16} />
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="wrap-anywhere">{t("account.line", { email: account.email })}</span>
              {account.connectedByName && <span className="text-ink-3 wrap-anywhere">{t("account.by", { name: account.connectedByName })}</span>}
            </span>
          </span>
          <span className="flex flex-wrap items-center gap-2">
            {!account.lost && <DriveConnectForm drive={p.drive} label={t("account.switch")} variant="ghost" />}
            <ConfirmAction
              action={p.drive.disconnect}
              hidden={{ orgId: p.drive.orgId, from: p.drive.from }}
              trigger={t("account.disconnect")}
              triggerVariant="ghost"
              title={t("account.disconnectTitle", { email: account.email })}
              description={t("account.disconnectText", { email: account.email })}
              confirmLabel={t("account.disconnect")}
              pendingLabel={t("account.disconnecting")}
            />
          </span>
        </div>
      ) : (
        p.folderSet && (
          <div className="flex flex-col items-start gap-2 text-sm text-ink-3">
            <p>{t("account.otherHint")}</p>
            <DriveConnectForm drive={p.drive} label={t("account.other")} variant="secondary" />
          </div>
        )
      ))}
      {!p.pickerEnabled && (
        <Banner tone="neutral" live={false}>
          {t("pickerOff")}
        </Banner>
      )}
      <Note>{p.message}</Note>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// 5. Era tidigare möten

export function HistoryStep({
  importHref,
  historyCount,
  onOpen,
  upload,
}: {
  importHref: string;
  historyCount: number;
  onOpen?: () => void;
  /** Ladda upp (0074, no Google Drive): the file upload, shown in place of the Drive import's link. */
  upload?: ReactNode;
}) {
  const t = useTranslations("onboarding.history");
  return (
    <div className="flex flex-col gap-6">
      <ol className="flex flex-col gap-4 text-sm text-ink-2">
        {[
          [t("pick"), t(upload ? "pickTextUpload" : "pickText")],
          [t(upload ? "countUpload" : "count"), t(upload ? "countTextUpload" : "countText")],
          [t("order"), t("orderText")],
        ].map(([title, d], i) => (
          <li key={title} className="flex gap-4">
            <span className="grid size-7 flex-none place-items-center rounded-full bg-sunk font-mono text-xs text-ink-2" aria-hidden="true">
              {i + 1}
            </span>
            <span className="flex flex-col gap-0.5 pt-0.5">
              <span className="font-medium text-ink">{title}</span>
              {d}
            </span>
          </li>
        ))}
      </ol>
      {historyCount > 0 && (
        <p className="flex items-center gap-2 text-sm text-green">
          <IconCheck size={18} /> {t("soFar", { count: historyCount })}
        </p>
      )}
      {upload ?? (
        <div className="flex flex-col items-start gap-2">
          <ButtonLink href={importHref} variant="secondary" onClick={onOpen}>
            {historyCount > 0 ? t("more") : t("choose")}
          </ButtonLink>
          <p className={hintClass}>{t("hint")}</p>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// 6. Röster (valfritt)

export interface VoicesStepProps {
  people: { personId: string; name: string; role: string | null; consent: boolean }[];
  onConsent: (personId: string, consent: boolean) => void;
  pending?: string | null;
  error?: string | null;
  onBoard: () => void;
}

export function VoicesStep(p: VoicesStepProps) {
  const t = useTranslations("onboarding.voices");
  const id = useId();
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 rounded-lg bg-surface p-5 shadow-panel in-card:bg-sunk/60 in-card:shadow-none">
        <p className="font-medium">{t("soon")}</p>
        <p className="text-sm text-ink-2">{t("idea")}</p>
        <p className="text-sm text-ink-3">{t("notYet")}</p>
      </div>
      {p.people.length === 0 ? (
        <EmptyState title={t("noBoardTitle")} action={<Button variant="secondary" onClick={p.onBoard}>{t("addBoard")}</Button>}>
          <p>{t("noBoardText")}</p>
        </EmptyState>
      ) : (
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-3 text-sm font-medium">{t("legend")}</legend>
          <ul className="flex flex-col rounded-lg bg-surface shadow-panel in-card:-mx-6 in-card:bg-transparent in-card:shadow-none">
            {p.people.map((person) => (
              <li key={person.personId} className="border-t border-line px-4 py-3 first:border-t-0 in-card:px-6">
                <Check
                  id={`${id}-${person.personId}`}
                  title={
                    <>
                      {person.name}
                      {person.role && <span className="font-normal text-ink-3"> · {person.role}</span>}
                    </>
                  }
                  checked={person.consent}
                  disabled={p.pending === person.personId}
                  onCheckedChange={(v) => p.onConsent(person.personId, v === true)}
                >
                  {person.consent ? t("saidYes") : undefined}
                </Check>
              </li>
            ))}
          </ul>
          <p className={cn(hintClass, "mt-2")}>{t("askEach")}</p>
          <Note tone="danger">{p.error}</Note>
        </fieldset>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Klart

export function DoneStep({
  done,
  skipped,
  prepareHref,
  orgHref,
  onGo,
  editHref,
  ctx,
  actions,
  extras,
}: {
  done: StepId[];
  skipped: StepId[];
  prepareHref: string;
  orgHref: string;
  onGo?: (s: StepId) => void;
  /** Where a done step's setting lives now (Inställningar's section): "Ändra" links there. */
  editHref?: (s: StepId) => string;
  /** Whose steps the summary lists (the org's kind and preset, 0073). */
  ctx?: GuideContext;
  /** The buttons under the summary, in place of Förbered första mötet · Till föreningen. */
  actions?: ReactNode;
  /** Quiet optional lines under the buttons (`<li>`s): the format, Koppla din AI. */
  extras?: ReactNode;
}) {
  const t = useTranslations("onboarding");
  return (
    <div className="flex flex-col gap-8">
      <ul className="flex flex-col rounded-lg bg-surface shadow-panel">
        {stepIdsFor(ctx).map((id) => {
          const s = { id, copy: stepCopy(id, ctx) };
          const isDone = done.includes(s.id);
          return (
            <li key={s.id} className="flex min-h-12 items-center gap-3 border-t border-line px-4 py-2 first:border-t-0">
              <span className={cn("grid size-6 flex-none place-items-center", isDone ? "text-green" : "text-ink-3")} aria-hidden="true">
                {isDone ? <IconCheck size={18} /> : "–"}
              </span>
              <span className="flex-1">
                {t(`steps.${s.copy}.title`)}
                <span className="sr-only">{isDone ? t("done.isDone") : t("done.isSkipped")}</span>
              </span>
              {!isDone && onGo && (
                <Button variant="ghost" size="sm" onClick={() => onGo(s.id)}>
                  {skipped.includes(s.id) ? t("done.doNow") : t("done.open")}
                </Button>
              )}
              {isDone && editHref && (
                <ButtonLink href={editHref(s.id)} variant="ghost" size="sm">
                  {t("done.change")}
                  <span className="sr-only">: {t(`steps.${s.copy}.title`)}</span>
                </ButtonLink>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-3 max-[30rem]:flex-col max-[30rem]:items-stretch">
        {actions ?? (
          <>
            <ButtonLink href={prepareHref} variant="primary" size="lg">
              {t("done.prepare")}
            </ButtonLink>
            <ButtonLink href={orgHref} variant="ghost" size="lg">
              {t("done.toOrg")}
            </ButtonLink>
          </>
        )}
      </div>
      {extras && <ul className="flex max-w-[34rem] flex-col gap-2 text-sm text-ink-3">{extras}</ul>}
    </div>
  );
}
