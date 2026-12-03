import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MeetingRow } from "@/lib/db/types";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { parseProfile, type FormatKind, type FormatProfile } from "./schema";
import { ENKEL, STANDARD, type StandardKind } from "./standard";

/** The org's default format; no default row (or an unreadable one) means Enkel. */
export async function orgDefaultFormat(
  db: SupabaseClient,
  orgId: string,
): Promise<{ id: string | null; profile: FormatProfile }> {
  const { data, error } = await db
    .from("format_profiles")
    .select("id, profile")
    .eq("org_id", orgId)
    .eq("is_default", true)
    .maybeSingle();
  if (error) throw new Error(`orgDefaultFormat: ${error.message}`);
  const profile = data ? parseProfile(data.profile) : null;
  return data && profile ? { id: data.id as string, profile } : { id: null, profile: ENKEL };
}

/** Service role: a stored profile by id (meetings keep `format_profile_id`). */
export async function formatById(id: string): Promise<FormatProfile | null> {
  const { data, error } = await supabaseAdmin().from("format_profiles").select("profile").eq("id", id).maybeSingle();
  if (error) throw new Error(`formatById: ${error.message}`);
  return data ? parseProfile(data.profile) : null;
}

/**
 * The org's saved formats, newest first (a learned one only as a live template, 0093). `custom`: a version that is not a standard constant (a
 * learned format, or a Styrelseprotokoll with the stadgar's items, R3-I2) — offered by id, since
 * choosing the bare standard would lose it. `requiredCount`: how many stadgar items it carries.
 */
export async function listOrgFormats(
  db: SupabaseClient,
  orgId: string,
): Promise<{ id: string; kind: FormatKind; isDefault: boolean; createdAt: string; custom: boolean; requiredCount: number; name?: string }[]> {
  const { data, error } = await db
    .from("format_profiles")
    .select("id, kind, is_default, created_at, profile")
    .eq("org_id", orgId)
    .order("created_at", { ascending: false });
  if (error) throw new Error(`listOrgFormats: ${error.message}`);
  // Templates (0093): a learned format is listed only as a live template, under its name. Older
  // saves of the same format and deleted templates stay in the table (past meetings use them).
  const { data: tpl, error: tplError } = await db.from("format_templates").select("format_profile_id, name").eq("org_id", orgId).is("deleted_at", null);
  if (tplError) throw new Error(`listOrgFormats: templates: ${tplError.message}`);
  const templateName = new Map(((tpl ?? []) as { format_profile_id: string; name: string }[]).map((t) => [t.format_profile_id, t.name]));
  return (data ?? []).filter((r) => r.kind !== "learned" || templateName.has(r.id as string)).map((r) => {
    const kind = r.kind as FormatKind;
    const profile = parseProfile(r.profile);
    return {
      id: r.id as string,
      kind,
      isDefault: r.is_default as boolean,
      createdAt: r.created_at as string,
      custom: kind === "learned" || (profile !== null && kind in STANDARD && canonical(profile) !== canonical(STANDARD[kind as keyof typeof STANDARD])),
      requiredCount: profile?.requiredItems.length ?? 0,
      ...(templateName.has(r.id as string) ? { name: templateName.get(r.id as string)! } : profile?.name ? { name: profile.name } : {}),
    };
  });
}

/** Admin only (the DB function checks): makes a new version of a standard format the default. */
export async function chooseStandardFormat(
  db: SupabaseClient,
  orgId: string,
  kind: "veckomote" | "styrelseprotokoll" | "enkel",
): Promise<string> {
  const { data, error } = await db.rpc("set_default_format", {
    p_org_id: orgId,
    p_kind: kind,
    p_profile: STANDARD[kind],
  });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return data as string;
}

/** Admin only: re-adopt an earlier version of this org's formats. */
export async function adoptFormat(db: SupabaseClient, orgId: string, profileId: string): Promise<void> {
  const { error } = await db.rpc("set_default_format_id", { p_org_id: orgId, p_profile_id: profileId });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
}

/** JSON with object keys sorted: jsonb does not keep key order, so profiles compare by this. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Service role: the id of a NON-default row equal to the standard `kind` constant, reused when
 * one exists, else inserted (the start screen's format override and Testmöte). Never touches
 * the org default. Two concurrent first calls may both insert; both rows are equal and harmless.
 */
export async function ensureStandardRow(
  orgId: string,
  kind: StandardKind,
  db: SupabaseClient = supabaseAdmin(),
): Promise<string> {
  const want = canonical(STANDARD[kind]);
  const { data, error } = await db
    .from("format_profiles")
    .select("id, profile")
    .eq("org_id", orgId)
    .eq("kind", kind)
    .eq("is_default", false)
    .order("created_at", { ascending: false });
  if (error) throw new Error(`ensureStandardRow: ${error.message}`);
  const found = (data ?? []).find((r) => canonical(r.profile) === want);
  if (found) return found.id as string;
  const { data: created, error: insertError } = await db
    .from("format_profiles")
    .insert({ org_id: orgId, kind, profile: STANDARD[kind], is_default: false })
    .select("id")
    .single();
  if (insertError || !created) throw new Error(`ensureStandardRow: ${insertError?.message ?? "no row"}`);
  return created.id as string;
}

/** The profile a meeting runs with: its stored row, else (no row, or one deleted since) Enkel. */
export async function profileFor(meeting: Pick<MeetingRow, "format_profile_id">): Promise<FormatProfile> {
  if (!meeting.format_profile_id) return ENKEL;
  return (await formatById(meeting.format_profile_id)) ?? ENKEL;
}
