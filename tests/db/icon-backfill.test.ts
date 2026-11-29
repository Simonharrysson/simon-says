import { readFileSync } from "node:fs";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { backfillOrgIcons } from "@/lib/orgs/icon-backfill";
import { adminClient, hasLocalSupabase } from "@/test/local-supabase";

// The one-off backfill of pre-0076 logos (scripts/backfill-org-icons.ts) against the local stack,
// with the service role as the script uses it. Fictional, generated logos.

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../../fixtures/logos/${name}`, import.meta.url)));

describe.skipIf(!hasLocalSupabase)("backfill org icons (0076)", () => {
  const db = hasLocalSupabase ? adminClient() : (null as never);
  const ids: Record<string, string> = {};
  const versions: Record<string, string> = {};

  async function legacyOrg(key: string, bytes: Uint8Array | null) {
    const { data } = await db.from("orgs").insert({ name: `Backfill ${key} ${Date.now()}`, created_by: null }).select("id").single();
    const id = data!.id as string;
    if (bytes) expect((await db.storage.from("org-logos").upload(`${id}/logo`, bytes, { contentType: "image/png", upsert: true })).error).toBeNull();
    const version = new Date(Date.now() - 60_000).toISOString();
    expect((await db.from("orgs").update({ logo_updated_at: version }).eq("id", id)).error).toBeNull();
    ids[key] = id;
    versions[key] = version;
  }

  beforeAll(async () => {
    await legacyOrg("dark", fixture("dark-transparent.png"));
    await legacyOrg("wordmark", fixture("wide-wordmark.png"));
    await legacyOrg("corrupt", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13]));
    await legacyOrg("raced", fixture("dark-transparent.png"));
  });

  it("dry run changes nothing", async () => {
    await backfillOrgIcons(db, { dryRun: true });
    const { data } = await db.from("orgs").select("icon_bg").in("id", Object.values(ids));
    expect(data!.every((r) => r.icon_bg === null)).toBe(true);
  });

  it("upgrades, marks the corrupt one, skips a row changed meanwhile; then is idempotent", async () => {
    const lines: string[] = [];
    const sum = await backfillOrgIcons(db, {
      log: (l) => lines.push(l),
      // An admin saves a new icon for "raced" between the backfill's read and its writes.
      beforeWrite: async (id) => {
        if (id !== ids.raced) return;
        await db.from("orgs").update({ logo_updated_at: new Date().toISOString(), icon_bg: "#123456", icon_crop: { cx: 0.5, cy: 0.5, zoom: 1 } }).eq("id", id);
      },
    });
    expect(sum.done).toBeGreaterThanOrEqual(2);
    expect(sum.failed).toBeGreaterThanOrEqual(1);
    expect(sum.skipped).toBeGreaterThanOrEqual(1);

    // Done: a 512 square on a background from its pixels, the old file kept as the original, a new version.
    const { data: dark } = await db.from("orgs").select("icon_bg, icon_crop, icon_original_at, logo_updated_at").eq("id", ids.dark).single();
    expect(dark!.icon_bg).toBe("#ffffff");
    expect((dark!.icon_crop as { zoom: number }).zoom).toBeGreaterThan(1); // the artwork fills the square
    expect(dark!.icon_original_at).toBeTruthy();
    expect(Date.parse(dark!.logo_updated_at as string)).toBeGreaterThan(Date.parse(versions.dark));
    const icon = await db.storage.from("org-logos").download(`${ids.dark}/logo`);
    const meta = await sharp(Buffer.from(await icon.data!.arrayBuffer())).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([512, 512, "webp"]);
    const original = await db.storage.from("org-icon-originals").download(`${ids.dark}/original`);
    expect((await sharp(Buffer.from(await original.data!.arrayBuffer())).metadata()).width).toBe(512);

    // Failed: marked, shown as it is, no original, never retried.
    const { data: corrupt } = await db.from("orgs").select("icon_bg, icon_crop, icon_original_at, logo_updated_at").eq("id", ids.corrupt).single();
    expect({ ...corrupt, logo_updated_at: Date.parse(corrupt!.logo_updated_at as string) }).toEqual({ icon_bg: "transparent", icon_crop: null, icon_original_at: null, logo_updated_at: Date.parse(versions.corrupt) });

    // Raced: the admin's save stands; the backfill wrote nothing.
    const { data: raced } = await db.from("orgs").select("icon_bg, icon_original_at").eq("id", ids.raced).single();
    expect(raced).toEqual({ icon_bg: "#123456", icon_original_at: null });
    const stored = await db.storage.from("org-logos").download(`${ids.raced}/logo`);
    expect(Buffer.from(await stored.data!.arrayBuffer()).equals(Buffer.from(fixture("dark-transparent.png")))).toBe(true);

    // A second run finds none of these.
    const again: string[] = [];
    await backfillOrgIcons(db, { log: (l) => again.push(l) });
    expect(again.filter((l) => Object.values(ids).some((id) => l.startsWith(id)))).toEqual([]);
  });
});
