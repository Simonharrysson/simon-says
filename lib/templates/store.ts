import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseProfile, type FormatProfile } from "@/lib/formats/schema";
import type { TemplateKind } from "./file";

// An org's templates (0093 format_templates): the one list the start card, the start screen and
// the settings read, so every place names a template the same way (no "Ert format (inlärt …)" next
// to "Ert format"). Read as the viewer: RLS lets every member read the list and its format; the
// kept file is never read here.

export interface OrgTemplate {
  /** format_templates.id (also the kept file's name). */
  id: string;
  /** The format_profiles row a meeting started with it stores. */
  profileId: string;
  name: string;
  profile: FormatProfile;
  /** The kept file's kind, null when it has none (a learned format from before uploads). */
  fileKind: TemplateKind | null;
  createdAt: string;
}

/** The org's live templates, newest first. A template whose format no longer parses is left out. */
export async function listTemplates(db: SupabaseClient, orgId: string): Promise<OrgTemplate[]> {
  const { data, error } = await db
    .from("format_templates")
    .select("id, format_profile_id, name, file_kind, created_at")
    .eq("org_id", orgId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false });
  if (error) throw new Error(`listTemplates: ${error.message}`);
  const rows = (data ?? []) as { id: string; format_profile_id: string; name: string; file_kind: TemplateKind | null; created_at: string }[];
  if (!rows.length) return [];
  const { data: profiles, error: profileError } = await db
    .from("format_profiles")
    .select("id, profile")
    .eq("org_id", orgId)
    .in(
      "id",
      rows.map((r) => r.format_profile_id),
    );
  if (profileError) throw new Error(`listTemplates: ${profileError.message}`);
  const byId = new Map(((profiles ?? []) as { id: string; profile: unknown }[]).map((p) => [p.id, parseProfile(p.profile)]));
  return rows.flatMap((r) => {
    const profile = byId.get(r.format_profile_id);
    return profile
      ? [{ id: r.id, profileId: r.format_profile_id, name: r.name, profile, fileKind: r.file_kind, createdAt: r.created_at }]
      : [];
  });
}

/**
 * Format ids that belong to a deleted template of this org: never started with again (a stale
 * `?mall=` or start screen), never offered. Service role or the viewer's client.
 */
export async function deletedTemplateProfiles(db: SupabaseClient, orgId: string, profileIds: string[]): Promise<Set<string>> {
  if (!profileIds.length) return new Set();
  const { data, error } = await db
    .from("format_templates")
    .select("format_profile_id")
    .eq("org_id", orgId)
    .not("deleted_at", "is", null)
    .in("format_profile_id", profileIds);
  if (error) throw new Error(`deletedTemplateProfiles: ${error.message}`);
  return new Set(((data ?? []) as { format_profile_id: string }[]).map((r) => r.format_profile_id));
}
