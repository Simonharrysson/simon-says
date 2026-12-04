"use server";

import { revalidatePath } from "next/cache";
import { getLocale, getTranslations } from "next-intl/server";
import { isUuid } from "@/lib/db/ids";
import { myRole, setSummarySettings, updateOrgSettings } from "@/lib/db/orgs";
import type { SummaryMode } from "@/lib/db/types";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { hasTree } from "@/lib/foretag/tree";
import { orgDriveAccount } from "@/lib/google/drive-account";
import { isDocMode, type DocMode } from "@/lib/orgs/doc-mode";
import { isMeetingLanguage, type MeetingLanguage } from "@/lib/elevenlabs/language";
import { accessChoices, accessOf, isOrgAccess, type OrgAccess } from "@/lib/orgs/access";
import { canCreateForetag } from "@/lib/foretag/gate";
import { reconcileAfter } from "@/lib/foretag/reconcile";
import { supabaseAdmin } from "@/lib/supabase/admin";

// Inställningar's save-on-change controls (a switch, the summary's choices): each saves only what
// changed and returns the outcome, so the page says "Sparat" only after it worked and can roll
// back otherwise. Admins only, as the form actions they sit beside (RLS and the DB functions
// check again); updateOrgAction / updateSummaryAction stay as they were.

export type SettingResult = { ok: true } | { ok: false; message: string };

const FLAGS = ["share_transcript", "show_on_status", "require_task_fields", "invite_attendees"] as const;
export type OrgFlagName = (typeof FLAGS)[number];

async function failed(): Promise<SettingResult> {
  return { ok: false, message: (await getTranslations("org.settings"))("saveFailed") };
}

async function adminDb(orgId: string) {
  if (!isUuid(orgId)) return null;
  const db = await createSupabaseServerClient();
  return (await myRole(db, orgId)) === "admin" ? db : null;
}

/** One switch of the förening: that column only (a rename meanwhile is never overwritten). */
export async function setOrgFlagAction(orgId: string, flag: OrgFlagName, value: boolean): Promise<SettingResult> {
  if (!(FLAGS as readonly string[]).includes(flag) || typeof value !== "boolean") return failed();
  const db = await adminDb(orgId);
  if (!db) return failed();
  if (!(await updateOrgSettings(db, orgId, { [flag]: value }))) return failed();
  revalidatePath(`/orgs/${orgId}`);
  return { ok: true };
}

const SUMMARY_MODES: SummaryMode[] = ["missed", "all", "selected", "off"];

/** "Sammanfattning efter mötet" (0037): the mode and, for "selected", the ticked people. */
export async function saveSummaryAction(orgId: string, mode: SummaryMode, personIds: string[]): Promise<SettingResult> {
  if (!SUMMARY_MODES.includes(mode) || !Array.isArray(personIds)) return failed();
  const db = await adminDb(orgId);
  if (!db) return failed();
  if (!(await setSummarySettings(db, orgId, mode, personIds.map(String).filter(isUuid)))) return failed();
  revalidatePath(`/orgs/${orgId}`);
  return { ok: true };
}

/**
 * "Var ska mötesdokumenten ligga?" (0074): Google Drive or in Simon Says ("Ladda upp"). That
 * column only; admins only (here and in the database: the column grant and orgs_update). Takes
 * effect from the next meeting: a running meeting keeps what it started with.
 */
export async function setDocModeAction(orgId: string, mode: DocMode): Promise<SettingResult> {
  if (!isDocMode(mode)) return failed();
  const db = await adminDb(orgId);
  if (!db) return failed();
  const { data, error } = await db.from("orgs").update({ doc_mode: mode }).eq("id", orgId).select("id");
  if (error || !(data ?? []).length) {
    if (error) console.error(`settings: doc mode: ${error.code ?? error.message}`);
    return failed();
  }
  revalidatePath(`/orgs/${orgId}`);
  return { ok: true };
}

/**
 * "Spara i Google Docs" (0094): each meeting's final protocol copied once into the org's meeting
 * folder when it ends. That column only; admins only (here and in the database: the column grant
 * and orgs_update). Takes effect for meetings that end from now on.
 */
export async function setGoogleExportAction(orgId: string, on: boolean): Promise<SettingResult> {
  if (typeof on !== "boolean") return failed();
  const db = await adminDb(orgId);
  if (!db) return failed();
  // Turning on needs an export that can happen: no groups (exportable()), and the org's Drive
  // account connected and not lost (the consent's callback turns it on otherwise). Off always works.
  if (on) {
    const { data: org } = await db.from("orgs").select("kind, groups_enabled").eq("id", orgId).maybeSingle();
    if (!org || hasTree(org as { kind?: string | null; groups_enabled?: boolean | null })) return failed();
    const account = await orgDriveAccount(orgId).catch(() => null);
    if (!account || account.lostAt) return failed();
  }
  const { data, error } = await db.from("orgs").update({ google_export: on }).eq("id", orgId).select("id");
  if (error || !(data ?? []).length) {
    if (error) console.error(`settings: google export: ${error.code ?? error.message}`);
    return failed();
  }
  revalidatePath(`/orgs/${orgId}`);
  return { ok: true };
}

/** Funktioner (0072): Stadgar for this org, admins only (set_org_modules decides again). Kunder is gone (PR E). */
export async function setOrgModuleAction(orgId: string, module: "stadgar", value: boolean): Promise<SettingResult> {
  if (module !== "stadgar" || typeof value !== "boolean") return failed();
  const db = await adminDb(orgId);
  if (!db) return failed();
  const { data, error } = await db.rpc("set_org_modules", {
    p_org_id: orgId,
    p_customers: null,
    p_stadgar: value,
  });
  if (error) console.error(`set_org_modules: ${error.message}`);
  if (error || data !== true) return failed();
  revalidatePath(`/orgs/${orgId}`);
  return { ok: true };
}

/**
 * Mötesspråk (0084): the language the förening's meetings are transcribed in. That column only;
 * admins only (the column grant and orgs_update). Takes effect from the next session of a meeting.
 */
export async function setMeetingLanguageAction(orgId: string, language: MeetingLanguage | "starter"): Promise<SettingResult> {
  if (language !== "starter" && !isMeetingLanguage(language)) return failed();
  const db = await adminDb(orgId);
  if (!db) return failed();
  // "Startarens språk": nothing saved, each meeting follows whoever starts it.
  const { data, error } = await db.from("orgs").update({ meeting_language: language === "starter" ? null : language }).eq("id", orgId).select("id");
  if (error || !(data ?? []).length) {
    if (error) console.error(`settings: meeting language: ${error.code ?? error.message}`);
    return failed();
  }
  revalidatePath(`/orgs/${orgId}`);
  return { ok: true };
}

/**
 * "Vem ser vilka möten?" (0100), admins only (here and in the database). "alla" / "grupper": the
 * tree switch (set_org_groups, which checks admin again). "foretag" from a förening: the allow-list
 * only (lib/foretag/gate.ts) and one way (set_org_foretag, the service role, which checks admin
 * again). A Företag keeps its kind and only switches its tree ("alla" off, "foretag" on). Nothing
 * is deleted; who sees what follows (reconcileAfter).
 */
export async function setOrgAccessAction(orgId: string, access: OrgAccess): Promise<SettingResult> {
  if (!isOrgAccess(access)) return failed();
  const db = await adminDb(orgId);
  if (!db) return failed();
  const [{ data: org }, { data: auth }] = await Promise.all([db.from("orgs").select("kind, groups_enabled").eq("id", orgId).maybeSingle(), db.auth.getUser()]);
  const user = auth.user;
  if (!org || !user || org.kind === "privat") return failed();
  const company = org.kind === "foretag";
  if (accessOf(org as { kind?: string | null; groups_enabled?: boolean | null }) === access) return { ok: true };
  if (!accessChoices(company, canCreateForetag(user.email)).includes(access)) return failed();
  const t = await getTranslations({ locale: await getLocale(), namespace: "foretag" });
  const toCompany = access === "foretag" && !company;
  const { data, error } = toCompany
    ? await supabaseAdmin().rpc("set_org_foretag", { p_user: user.id, p_org_id: orgId, p_root_name: t("list.rootName").slice(0, 40) })
    : await db.rpc("set_org_groups", { p_org_id: orgId, p_on: access !== "alla", p_root_name: t(company ? "list.rootName" : "groups.rootDefault").slice(0, 40) });
  if (error) console.error(`settings: access: ${error.message}`.slice(0, 200));
  if (error || data !== true) return failed();
  // Narrower (the tree on, or a Företag): share links (0092) on meetings their creator can no
  // longer see stop working, as leaving the org does. Best effort: the change itself is saved.
  if (access !== "alla") {
    const revoked = await supabaseAdmin().rpc("revoke_unseen_share_links", { p_org_id: orgId });
    if (revoked.error) console.error(`settings: access: share links: ${revoked.error.message}`.slice(0, 200));
  }
  // Who can see what changed: Doc access and held tasks follow (lib/foretag/reconcile.ts).
  reconcileAfter(orgId);
  revalidatePath(`/orgs/${orgId}`);
  revalidatePath(`/orgs/${orgId}/kom-igang`);
  // A Företag's pages differ (Personer, the start screen): the layout's org list re-reads the kind.
  if (toCompany) revalidatePath("/", "layout");
  return { ok: true };
}
