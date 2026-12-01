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

/**
 * Does EVERY member of the org read this protocol? Only those may feed what everyone receives
 * (the org's goals, the prepared agenda Doc). Rows from before 0082 (null): only while the tree is off.
 */
export function everyoneReads(audience: string | null, tree: boolean): boolean {
  return audience === "org" || (audience === null && !tree);
}
