"use client";

import { useLocale, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { LogoStep } from "@/components/onboarding/steps";
import type { IconEditorSource, IconSaveInput } from "@/components/onboarding/IconEditor";
import { renameOrgAction, saveProfileAction } from "@/app/(app)/orgs/[id]/kom-igang/actions";
import { originalUrl, parseBg, parseCrop, type IconBg, type IconCrop } from "@/lib/orgs/icon";
import { LOGO_MAX_INPUT_BYTES, isLogoType, logoUrl as versionedLogoUrl } from "@/lib/orgs/logo";
import { parseProfile, profileInput, sameProfile, type OrgProfile, type ProfileErrors, type ProfileInput } from "@/lib/orgs/profile";
import { BoardFromWebsite } from "./BoardFromWebsite";
import { SaveState, useSaveState } from "./SaveState";

// Föreningen: the name, the logo and "Om oss" with its links. One editor, used by Inställningar →
// Föreningen (with its own Spara) and by Kom igång's first step (whose Fortsätt saves it).

export interface OrgDetailsInitial {
  id: string;
  name: string;
  logoUpdatedAt: string | null;
  /** The icon's original and the crop and background it was cut with (0076); null for a logo from before. */
  iconOriginalAt?: string | null;
  iconCrop?: unknown;
  iconBg?: string | null;
  profile?: Partial<OrgProfile>;
}

export function useOrgDetails(org: OrgDetailsInitial) {
  const t = useTranslations("onboarding");
  const pt = useTranslations("profile");
  const locale = useLocale();
  const router = useRouter();
  const [savedName, setSavedName] = useState(org.name);
  const [name, setName] = useState(org.name);
  const [nameError, setNameError] = useState<string | undefined>();
  const [logoAt, setLogoAt] = useState(org.logoUpdatedAt);
  const [icon, setIcon] = useState<{ originalAt: string | null; crop: IconCrop | null; bg: IconBg | null }>(() => ({
    originalAt: org.iconOriginalAt ?? null,
    crop: parseCrop(org.iconCrop),
    bg: parseBg(org.iconBg),
  }));
  const [editor, setEditor] = useState<{ open: boolean; source: IconEditorSource | null; fresh: boolean }>({ open: false, source: null, fresh: false });
  const [logoBusy, setLogoBusy] = useState(false);
  const [logoMsg, setLogoMsg] = useState<{ text: string; tone: "neutral" | "danger" | "success" } | null>(null);
  const [savedProfile, setSavedProfile] = useState<Partial<OrgProfile>>(org.profile ?? {});
  const [profile, setProfile] = useState<ProfileInput>(() => profileInput(org.profile ?? {}));
  const [profileErrors, setProfileErrors] = useState<ProfileErrors | undefined>();

  /** A picked or dropped file: checked, then "Redigera ikon" opens on it. Nothing is saved yet. */
  const pickFile = (file: File) => {
    setLogoMsg(null);
    if (!isLogoType(file.type)) return setLogoMsg({ text: t("logo.wrongType"), tone: "danger" });
    if (file.size > LOGO_MAX_INPUT_BYTES) return setLogoMsg({ text: t("logo.tooBigInput"), tone: "danger" });
    setEditor({ open: true, source: { kind: "file", file }, fresh: true });
  };

  /** "Redigera ikon": the original with the last crop, or (a logo from before 0076) the stored icon. */
  const editIcon = () => {
    const original = originalUrl(org.id, icon.originalAt);
    const stored = original ?? versionedLogoUrl(org.id, logoAt);
    if (!stored) return;
    setLogoMsg(null);
    setEditor({ open: true, source: { kind: "stored", url: stored, original: Boolean(original), fallback: original ? versionedLogoUrl(org.id, logoAt) : null }, fresh: false });
  };

  const saveIcon = async (input: IconSaveInput): Promise<string | null> => {
    const form = new FormData();
    form.set("icon", input.icon, "icon");
    if (input.original) form.set("original", input.original, "original");
    form.set("crop", JSON.stringify(input.crop));
    form.set("bg", input.bg);
    try {
      const res = await fetch(`/api/orgs/${org.id}/logo`, { method: "POST", body: form });
      const json = (await res.json().catch(() => null)) as { updatedAt?: string; originalAt?: string | null; crop?: unknown; bg?: string | null; message?: string } | null;
      if (!res.ok || !json?.updatedAt) return json?.message ?? t("logo.saveFailed");
      setLogoAt(json.updatedAt);
      setIcon({ originalAt: json.originalAt ?? null, crop: parseCrop(json.crop), bg: parseBg(json.bg) });
      setLogoMsg({ text: t("logo.saved"), tone: "success" });
      router.refresh();
      return null;
    } catch {
      return t("logo.offline");
    }
  };

  const removeLogo = async () => {
    setLogoBusy(true);
    const res = await fetch(`/api/orgs/${org.id}/logo`, { method: "DELETE" }).catch(() => null);
    if (res?.ok) {
      setLogoAt(null);
      setIcon({ originalAt: null, crop: null, bg: null });
      setLogoMsg({ text: t("logo.removed"), tone: "neutral" });
      router.refresh();
    } else setLogoMsg({ text: t("logo.removeFailed"), tone: "danger" });
    setLogoBusy(false);
  };

  const dirty = name.trim() !== savedName || !sameProfileInput(profile, savedProfile);

  /** Saves what changed (the name, then Om oss). Returns an error sentence, or null when saved. */
  const save = async (): Promise<string | null> => {
    if (name.trim() !== savedName) {
      const r = await renameOrgAction(org.id, name).catch(() => ({ ok: false as const, message: t("offlineShort") }));
      if (!r.ok) {
        setNameError(r.message);
        return r.message;
      }
      setSavedName(name.trim());
    }
    // Om oss (optional): saved only when something changed; empty fields are fine.
    const parsed = parseProfile(profile, locale);
    if (!parsed.ok) {
      setProfileErrors(parsed.errors);
      return pt("checkFields");
    }
    if (!sameProfile(parsed.profile, savedProfile)) {
      const r = await saveProfileAction(org.id, profile).catch(() => ({ ok: false as const, message: t("offlineShort"), errors: undefined }));
      if (!r.ok) {
        setProfileErrors(r.errors ?? { about: r.message });
        return r.message;
      }
      setSavedProfile(r.profile);
      setProfile(profileInput(r.profile));
    }
    router.refresh();
    return null;
  };

  return {
    name,
    savedName,
    /** The website as saved (canonical), or null. */
    savedWebsite: savedProfile.website_url ?? null,
    dirty,
    save,
    fields: {
      orgName: name.trim() || savedName,
      logoUrl: versionedLogoUrl(org.id, logoAt),
      busy: logoBusy,
      message: logoMsg,
      onFile: pickFile,
      onEdit: editIcon,
      onRemove: removeLogo,
      editor: {
        open: editor.open,
        onOpenChange: (open: boolean) => setEditor((e) => ({ ...e, open })),
        orgName: name.trim() || savedName,
        source: editor.source,
        // A new upload starts from its own default crop; re-editing from the last one.
        crop: editor.fresh ? null : icon.crop,
        bg: editor.fresh ? null : icon.bg,
        onSave: saveIcon,
      },
      name,
      onName: (v: string) => {
        setName(v);
        setNameError(undefined);
      },
      nameError,
      profile,
      onProfile: (field: keyof ProfileInput, text: string) => {
        setProfile((v) => ({ ...v, [field]: text }));
        setProfileErrors((e) => (e?.[field] ? { ...e, [field]: undefined } : e));
      },
      profileErrors,
    },
  };
}

const sameProfileInput = (input: ProfileInput, saved: Partial<OrgProfile>) => {
  const s = profileInput(saved);
  return (Object.keys(input) as (keyof ProfileInput)[]).every((k) => input[k].trim() === s[k].trim());
};

/**
 * Inställningar → Föreningen: the editor with its Spara (text fields; the logo saves on its own),
 * and "Hämta styrelsen från webbplatsen" under it, which also starts by itself when Spara saved a
 * new website. Kom igång shares `useOrgDetails` but never fetches the website.
 */
export function OrgDetailsForm({
  org,
  boardFetch = true,
  kind = "forening",
}: {
  org: OrgDetailsInitial;
  /** "Hämta styrelsen från webbplatsen": a förening's only (0072). */
  boardFetch?: boolean;
  /** orgs.kind: the name field and the "Om …" legend in the org's own word (företag, annat). */
  kind?: string | null;
}) {
  const t = useTranslations("org.settings");
  const logo = useTranslations("onboarding.logo");
  const pt = useTranslations("profile");
  const words =
    kind === "foretag"
      ? { team: true, nameLabel: logo("orgNameCompany"), profileLegend: pt("legendCompany"), profileIntro: pt("introTeam") }
      : kind === "annat"
        ? { team: true, nameLabel: logo("orgNameTeam"), profileLegend: pt("legendTeam"), profileIntro: pt("introTeam") }
        : {};
  const details = useOrgDetails(org);
  const { status, run } = useSaveState();
  const [autoFetch, setAutoFetch] = useState(0);
  const lastWebsite = useRef(details.savedWebsite);
  useEffect(() => {
    if (details.savedWebsite === lastWebsite.current) return;
    lastWebsite.current = details.savedWebsite;
    if (details.savedWebsite) setAutoFetch((n) => n + 1);
  }, [details.savedWebsite]);
  return (
    <div className="flex max-w-[40rem] flex-col gap-6">
      <form
        className="flex flex-col gap-6"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void run(details.save);
        }}
      >
        <LogoStep {...details.fields} profileOpen {...words} />
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" loading={status.state === "saving"} disabled={!details.dirty && status.state !== "error"}>
            {t("save")}
          </Button>
          <SaveState status={status} />
        </div>
      </form>
      {boardFetch && details.savedWebsite && <BoardFromWebsite orgId={org.id} website={details.savedWebsite} autoStart={autoFetch} />}
    </div>
  );
}

/** Företag → Inställningar: the logo and the website (no name: it has its own form; no Om oss). */
export function CompanyDetailsForm({ org }: { org: OrgDetailsInitial }) {
  const t = useTranslations("foretag.settings");
  const details = useOrgDetails(org);
  const { status, run } = useSaveState();
  return (
    <form
      className="flex max-w-[40rem] flex-col gap-6"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void run(details.save);
      }}
    >
      <LogoStep {...details.fields} hideName logoHint={t("logoHint")} profileOpen profileFields={["website"]} profileLegend={t("websiteLegend")} profileIntro={t("websiteIntro")} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" loading={status.state === "saving"} disabled={!details.dirty && status.state !== "error"}>
          {t("save")}
        </Button>
        <SaveState status={status} />
      </div>
    </form>
  );
}
