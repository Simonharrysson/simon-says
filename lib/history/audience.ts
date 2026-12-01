// "Vem ska se det här?" (0082): who may read a batch of imported old protocols. Pure, shared by
// the import UI, the routes and the readers.

export const AUDIENCES = ["me", "admins", "org"] as const;
/** 'me': only the admin who imported · 'admins': the org's admins · 'org': every member. */
export type ImportAudience = (typeof AUDIENCES)[number];

/** The pick the import starts on: only the importer while the org uses the tree, else everyone. */
export function defaultAudience(tree: boolean): ImportAudience {
  return tree ? "me" : "org";
}

/** A valid audience, or null (missing or anything else). */
export function parseAudience(value: unknown): ImportAudience | null {
  return typeof value === "string" && (AUDIENCES as readonly string[]).includes(value) ? (value as ImportAudience) : null;
}


// ---------------------------------------------------------------------------------------------
// Who reads, and the tiers derived outputs (the goals) are made and stored for (0082).

/** The person something is read for. */
export interface Viewer {
  userId: string;
  isAdmin: boolean;
}

/**
 * A goal set's audience: 'alla' (from protocols every member reads), 'admins' (Alla + Admins),
 * 'user:<id>' (also that user's own "Bara jag" imports).
 */
export type GoalTier = "alla" | "admins" | `user:${string}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isGoalTier(value: unknown): value is GoalTier {
  return value === "alla" || value === "admins" || (typeof value === "string" && value.startsWith("user:") && UUID.test(value.slice(5)));
}

/**
 * A reader: one person (`Viewer`), or `null` for a SHARED artefact (the agenda Doc, a prepared
 * agenda, a meeting's start): only what every member reads (audience 'org', rows from before 0082
 * while the tree is off, the 'alla' goal tier).
 */
export type Reader = Viewer | null;

/** May `viewer` read an imported protocol (the same rule as RLS, history_can_read)? */
export function canRead(row: { audience: string | null; imported_by: string | null }, viewer: Reader, tree: boolean): boolean {
  if (row.audience === "org") return true;
  if (!viewer) return row.audience === null && !tree;
  if (row.audience === "admins") return viewer.isAdmin;
  if (row.audience === "me") return row.imported_by === viewer.userId;
  return viewer.isAdmin || !tree;
}

/** The PostgREST `or` filter for the protocols `viewer` reads (canRead, server side). */
export function viewerFilter(viewer: Reader, tree: boolean): string {
  if (!viewer) return tree ? "audience.eq.org" : "audience.eq.org,audience.is.null";
  if (!UUID.test(viewer.userId)) throw new Error("viewer: bad user id");
  const own = `and(audience.eq.me,imported_by.eq.${viewer.userId})`;
  if (viewer.isAdmin) return `audience.is.null,audience.eq.org,audience.eq.admins,${own}`;
  return tree ? `audience.eq.org,${own}` : `audience.eq.org,audience.is.null,${own}`;
}

/**
 * The tier of something made from these protocols (all readable by `viewer`): the most specific
 * audience among them. Rows from before 0082 with the tree on are admins-only, so 'admins'.
 */
export function historyTier(rows: { audience: string | null }[], viewer: Reader, tree: boolean): GoalTier {
  if (!viewer) return "alla";
  if (rows.some((r) => r.audience === "me")) return `user:${viewer.userId}`;
  if (rows.some((r) => r.audience === "admins" || (r.audience === null && tree))) return "admins";
  return "alla";
}

/** The ONE goal set a reader gets among the org's tiers (as RLS, org_goal_tier; null: shared → alla). */
export function goalTierFor(tiers: Iterable<string>, viewer: Viewer | null): GoalTier {
  // Shared artefacts (null): the whole org's set only.
  if (!viewer || !viewer.isAdmin) return "alla";
  const set = new Set(tiers);
  // A user tier is built from Admins inputs too: only while its user is an admin (as RLS).
  const own = `user:${viewer.userId}` as const;
  if (set.has(own)) return own;
  if (set.has("admins")) return "admins";
  return "alla";
}
