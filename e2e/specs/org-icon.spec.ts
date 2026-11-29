import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import type { Locator, Page, TestInfo } from "@playwright/test";
import sharp from "sharp";
import { auditBorders, formatOffenders } from "../border-audit";
import { backfillOrgIcons } from "../../lib/orgs/icon-backfill";
import { expect, expectAccessible, test } from "../fixtures";

// The org icon (Slack-style, 0076): upload → "Redigera ikon" (crop, zoom, background, live
// previews) → Spara → ONE square icon at a fixed size everywhere, the name as text beside it, no
// forced tile in dark mode (the icon's own background decides). "Redigera ikon" re-opens the
// ORIGINAL with the last crop. Fixtures are fictional, generated logos: dark artwork on
// transparency (512×512) and a 4:1 wordmark (1200×300). Screenshots are attached for the PR
// (light and dark; 1440 on desktop, 390 on the phone project).

const fixture = (name: string) => fileURLToPath(new URL(`../../fixtures/logos/${name}`, import.meta.url));
const DETAILS = "Namn, ikon och om oss";

async function sizeFor(page: Page, info: TestInfo) {
  if (info.project.name === "desktop") await page.setViewportSize({ width: 1440, height: 900 });
}
const width = (info: TestInfo) => (info.project.name === "desktop" ? "1440" : "390");

async function shoot(page: Page, info: TestInfo, name: string, target?: Locator) {
  const body = target ? await target.screenshot({ animations: "disabled" }) : await page.screenshot({ fullPage: true, animations: "disabled" });
  await info.attach(`org-icon-${name}-${width(info)}`, { body, contentType: "image/png" });
}

const details = (page: Page) => page.locator("section", { has: page.getByRole("heading", { name: DETAILS }) });

/** Inställningar › Organisationen, file picked: the editor opens (nothing saved yet). */
async function pick(page: Page, orgUrl: string, file: string) {
  await page.goto(`${orgUrl}?flik=installningar&del=foreningen`);
  const input = details(page).locator('input[type="file"]');
  // A file picked before React hydrates the input is lost (no onChange): wait for its props.
  await page.waitForLoadState("networkidle");
  await expect.poll(() => input.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps")))).toBe(true);
  await input.setInputFiles(fixture(file));
  const dialog = page.getByRole("dialog", { name: "Redigera ikon" });
  await expect(dialog).toBeVisible();
  const stage = dialog.getByRole("group", { name: "Utsnitt" });
  await expect(stage).not.toHaveAttribute("data-source-size", "");
  return { dialog, stage };
}

const crop = async (stage: Locator) => JSON.parse((await stage.getAttribute("data-crop")) ?? "null") as { cx: number; cy: number; zoom: number };

/** An icon <img>: its box, its natural size, and the colour of a pixel near its top-left corner. */
async function icon(img: Locator) {
  await img.scrollIntoViewIfNeeded();
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  return img.evaluate((el: HTMLImageElement) => {
    const c = document.createElement("canvas");
    c.width = el.naturalWidth;
    c.height = el.naturalHeight;
    const ctx = c.getContext("2d")!;
    ctx.drawImage(el, 0, 0);
    const px = Array.from(ctx.getImageData(Math.round(el.naturalWidth * 0.01), Math.round(el.naturalHeight * 0.01), 1, 1).data);
    const cs = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    return {
      box: [Math.round(box.width), Math.round(box.height)],
      natural: [el.naturalWidth, el.naturalHeight],
      corner: px,
      radius: parseFloat(cs.borderTopLeftRadius),
      padding: parseFloat(cs.paddingTop),
      border: parseFloat(cs.borderTopWidth),
      background: cs.backgroundColor,
    };
  });
}

const headerIcon = (page: Page) => page.locator("header").filter({ has: page.getByRole("heading", { level: 1 }) }).locator("img[data-org-icon]");

test("org icon: a dark transparent logo → editor → keyboard crop, white background → square icon everywhere, light and dark; re-open shows the original and the crop @phone", async ({ page, seedOrg, db }, info) => {
  test.setTimeout(150_000);
  await sizeFor(page, info);
  const org = await seedOrg();
  const offenders: string[] = [];

  const { dialog, stage } = await pick(page, org.url, "dark-transparent.png");
  await expect(stage).toHaveAttribute("data-source-size", "512x512");
  // Like Slack: the artwork (without its transparent margin) fills the square; zoom out for more.
  const first = await crop(stage);
  expect(first.zoom).toBeGreaterThan(1.1);
  // Dark artwork on transparency starts on white (it would vanish on the dark surface).
  await expect(dialog.getByRole("radio", { name: "Vit" })).toBeChecked();
  await expect(dialog.locator("[data-contrast-hint]")).toHaveAttribute("data-contrast-hint", "");
  // Transparent is still a choice; the editor then says why it won't read, and offers white back.
  await dialog.getByText("Transparent", { exact: true }).click();
  await expect(dialog.locator("[data-contrast-hint]")).toHaveAttribute("data-contrast-hint", "darkMode");
  await expect(dialog.getByText("Loggan är mörk och syns dåligt i mörkt läge.")).toBeVisible();
  await shoot(page, info, "editor-hint-light", dialog);
  // Previews at list and header size, on the light and the dark surface.
  for (const mode of ["light", "dark"]) {
    await expect(dialog.locator(`[data-preview="${mode}"] canvas[data-preview-size="36"]`)).toHaveCount(1);
    await expect(dialog.locator(`[data-preview="${mode}"] canvas[data-preview-size="48"]`)).toHaveCount(1);
  }

  // Keyboard: zoom in twice, nudge right three times and up once.
  await stage.focus();
  await page.keyboard.press("+");
  await page.keyboard.press("+");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowUp");
  const cut = await crop(stage);
  expect(cut.zoom).toBeCloseTo(first.zoom * 1.21, 2);
  expect(cut.cx).toBeLessThan(first.cx); // the image moved right: the square sees more of its left
  expect(cut.cy).toBeGreaterThan(first.cy);
  // Återställ puts it back; redo the cut.
  await dialog.getByRole("button", { name: "Återställ" }).click();
  expect(await crop(stage)).toEqual(first);
  await stage.focus();
  await page.keyboard.press("+");
  await page.keyboard.press("+");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowUp");
  expect(await crop(stage)).toEqual(cut);

  await dialog.getByRole("button", { name: "Använd vit" }).click();
  await expect(dialog.getByRole("radio", { name: "Vit" })).toBeChecked();
  await expect(dialog.locator("[data-contrast-hint]")).toHaveAttribute("data-contrast-hint", "");
  offenders.push(...formatOffenders("editor (light)", await auditBorders(page)));
  await expectAccessible(page);
  await shoot(page, info, "editor-light", dialog);
  await shoot(page, info, "previews-light", dialog.locator("section", { has: page.getByRole("heading", { name: "Så här ser den ut" }) }));
  await page.emulateMedia({ colorScheme: "dark" });
  offenders.push(...formatOffenders("editor (dark)", await auditBorders(page)));
  await expectAccessible(page);
  await shoot(page, info, "editor-dark", dialog);
  await shoot(page, info, "previews-dark", dialog.locator("section", { has: page.getByRole("heading", { name: "Så här ser den ut" }) }));
  await page.emulateMedia({ colorScheme: "light" });

  await dialog.getByRole("button", { name: "Spara" }).click();
  await expect(dialog).toBeHidden();
  await expect(details(page).getByText("Ikonen är sparad.")).toBeVisible();
  const { data: row } = await db.from("orgs").select("icon_bg, icon_crop, icon_original_at, logo_updated_at").eq("id", org.id).single();
  expect(row?.icon_bg).toBe("#ffffff");
  expect(row?.icon_crop).toEqual(cut);
  expect(row?.icon_original_at).toBeTruthy();
  // Stored: a 512×512 WebP, and the original as uploaded (512×512 PNG here).
  const stored = await db.storage.from("org-logos").download(`${org.id}/logo`);
  const meta = await sharp(Buffer.from(await stored.data!.arrayBuffer())).metadata();
  expect([meta.width, meta.height, meta.format]).toEqual([512, 512, "webp"]);
  const original = await db.storage.from("org-icon-originals").download(`${org.id}/original`);
  expect((await sharp(Buffer.from(await original.data!.arrayBuffer())).metadata()).format).toBe("png");

  // The settings preview: square, 112 px.
  const preview = await icon(details(page).locator("img[data-org-icon]"));
  expect(preview.box).toEqual([112, 112]);

  // Header (48) and list (36), light and dark: the same square, the same white corner (the icon's
  // own background), no tile, padding or border around it.
  const corners: number[][] = [];
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(org.url);
    await expect(page.getByRole("heading", { level: 1, name: org.name })).toBeVisible();
    const h = await icon(headerIcon(page));
    expect(h.box).toEqual([48, 48]);
    expect(h.natural).toEqual([512, 512]);
    expect([h.padding, h.border]).toEqual([0, 0]);
    expect(h.background).toBe("rgba(0, 0, 0, 0)");
    expect(h.radius).toBeGreaterThan(8);
    corners.push(h.corner);
    offenders.push(...formatOffenders(`${org.url} (${scheme})`, await auditBorders(page)));
    await shoot(page, info, `header-${scheme}`);

    await page.goto("/orgs");
    const l = await icon(page.getByRole("link", { name: org.name }).locator("img[data-org-icon]"));
    expect(l.box).toEqual([36, 36]);
    corners.push(l.corner);
    offenders.push(...formatOffenders(`/orgs (${scheme})`, await auditBorders(page)));
    await shoot(page, info, `list-${scheme}`);
  }
  // White (the chosen background, lossy WebP allows a hair less), opaque, and identical in both modes.
  for (const c of corners) {
    expect(Math.min(...c.slice(0, 3))).toBeGreaterThanOrEqual(248);
    expect(c[3]).toBe(255);
    expect(c).toEqual(corners[0]);
  }
  await page.emulateMedia({ colorScheme: "light" });

  // Re-open: the ORIGINAL (not the 512 render), with the same crop and background.
  await page.goto(`${org.url}?flik=installningar&del=foreningen`);
  await page.waitForLoadState("networkidle");
  await details(page).getByRole("button", { name: "Redigera ikon" }).click();
  const again = page.getByRole("dialog", { name: "Redigera ikon" });
  const stage2 = again.getByRole("group", { name: "Utsnitt" });
  await expect(stage2).toHaveAttribute("data-source-size", "512x512");
  expect(await crop(stage2)).toEqual(cut);
  await expect(again.getByRole("radio", { name: "Vit" })).toBeChecked();
  // Avbryt changes nothing.
  await again.getByRole("button", { name: "Avbryt" }).click();
  await expect(again).toBeHidden();
  const { data: after } = await db.from("orgs").select("logo_updated_at").eq("id", org.id).single();
  expect(after?.logo_updated_at).toBe(row?.logo_updated_at);

  expect(offenders, "double borders (box in a box, or lines that touch)").toEqual([]);
});

test("org icon: a wide wordmark opens whole; zoom with the slider, black background; the icon is square, never a wide slot; re-open keeps the 1200×300 original and the crop", async ({ page, seedOrg, db }, info) => {
  await sizeFor(page, info);
  const org = await seedOrg();
  const { dialog, stage } = await pick(page, org.url, "wide-wordmark.png");
  await expect(stage).toHaveAttribute("data-source-size", "1200x300");
  // Like Slack: the wordmark fills the square first (cover); the admin zooms out for the whole word.
  const first = await crop(stage);
  expect(first.zoom).toBeGreaterThan(1.5);
  const slider = dialog.getByRole("slider", { name: "Zoom" });
  await slider.focus();
  await page.keyboard.press("Home"); // all the way out: the whole image
  expect((await crop(stage)).zoom).toBe(1);
  for (let i = 0; i < 100; i++) await page.keyboard.press("ArrowRight");
  const zoomed = await crop(stage);
  expect(zoomed.zoom).toBeGreaterThan(1.2);
  expect(zoomed.zoom).toBeLessThan(first.zoom);
  await dialog.getByText("Svart", { exact: true }).click();
  await dialog.getByRole("button", { name: "Spara" }).click();
  await expect(dialog).toBeHidden();

  const { data: row } = await db.from("orgs").select("icon_bg, icon_crop").eq("id", org.id).single();
  expect(row).toEqual({ icon_bg: "#000000", icon_crop: zoomed });

  await page.goto(org.url);
  const h = await icon(headerIcon(page));
  expect(h.box).toEqual([48, 48]);
  expect(h.natural).toEqual([512, 512]);
  // The square's size is in the server HTML (no layout shift).
  await expect(headerIcon(page)).toHaveAttribute("width", "48");
  await page.goto("/orgs");
  const l = await icon(page.getByRole("link", { name: org.name }).locator("img[data-org-icon]"));
  expect(l.box).toEqual([36, 36]);
  expect(await auditBorders(page)).toEqual([]);

  await page.goto(`${org.url}?flik=installningar&del=foreningen`);
  await page.waitForLoadState("networkidle");
  await details(page).getByRole("button", { name: "Redigera ikon" }).click();
  const stage2 = page.getByRole("dialog", { name: "Redigera ikon" }).getByRole("group", { name: "Utsnitt" });
  await expect(stage2).toHaveAttribute("data-source-size", "1200x300");
  expect(await crop(stage2)).toEqual(zoomed);
  await expect(page.getByRole("dialog").getByRole("radio", { name: "Svart" })).toBeChecked();
});

/** Stores a logo the way PR #67 did (the whole image, aspect kept, at most 256 px; no background chosen). */
async function seedLegacy(db: import("@supabase/supabase-js").SupabaseClient, orgId: string, bytes: Buffer) {
  // Lossless, so a flat colour stays exactly that colour.
  const legacy = await sharp(bytes).resize(256, 256, { fit: "inside" }).png().toBuffer();
  expect((await db.storage.from("org-logos").upload(`${orgId}/logo`, legacy, { contentType: "image/png", upsert: true })).error).toBeNull();
  const meta = await sharp(legacy).metadata();
  const version = new Date().toISOString();
  expect((await db.from("orgs").update({ logo_updated_at: version, logo_aspect: meta.width! / meta.height! }).eq("id", orgId)).error).toBeNull();
  return { size: [meta.width!, meta.height!], oldV: Date.parse(version).toString(36) };
}

/** A fictional opaque badge: a cream disc and a bar on a dark green square (like a club crest). */
const opaqueBadge = () =>
  sharp({ create: { width: 400, height: 400, channels: 3, background: "#1d4d2b" } })
    .composite([{ input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><circle cx="200" cy="200" r="130" fill="#f4efe6"/><rect x="120" y="185" width="160" height="30" fill="#1d4d2b"/></svg>') }])
    .png()
    .toBuffer();

test("org icon: the backfill turns logos from before 0076 into square icons that fill their square — opaque badge, dark on transparent, wide wordmark — before and after, light and dark", async ({ page, seedOrg, db }, info) => {
  test.setTimeout(180_000);
  await sizeFor(page, info);
  const cases = [
    { key: "opaque", file: await opaqueBadge(), bg: "#1d4d2b" },
    { key: "dark-transparent", file: readFileSync(fixture("dark-transparent.png")), bg: "#ffffff" },
    { key: "wordmark", file: readFileSync(fixture("wide-wordmark.png")), bg: null as string | null },
  ];
  const orgs = [];
  for (const c of cases) {
    const org = await seedOrg({ name: `Ikon ${c.key} ${Date.now().toString(36)}` });
    const { size, oldV } = await seedLegacy(db, org.id, c.file);
    orgs.push({ ...c, org, size, oldV });
  }
  const headerOf = (page: Page) => page.locator("header").filter({ has: page.getByRole("heading", { level: 1 }) });
  // Before the backfill: shown as they are (square, never a wide slot).
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const { key, org } of orgs) {
      await page.goto(org.url);
      expect((await icon(headerIcon(page))).box).toEqual([48, 48]);
      await shoot(page, info, `legacy-before-${key}-header-${scheme}`, headerOf(page));
    }
  }

  // The one-off backfill (scripts/backfill-org-icons.ts), as the coordinator runs it against prod.
  const sum = await backfillOrgIcons(db);
  expect(sum.done).toBeGreaterThanOrEqual(3);

  const offenders: string[] = [];
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const { key, org, oldV } of orgs) {
      await page.goto(org.url);
      // A new version: the page points at the new icon.
      expect(await headerIcon(page).getAttribute("src"), key).not.toContain(`v=${oldV}`);
      const h = await icon(headerIcon(page));
      expect(h.box).toEqual([48, 48]);
      expect(h.natural).toEqual([512, 512]);
      expect([h.padding, h.border, h.background]).toEqual([0, 0, "rgba(0, 0, 0, 0)"]); // no tile around it
      await shoot(page, info, `legacy-after-${key}-header-${scheme}`, headerOf(page));
    }
    await page.goto("/orgs");
    for (const { org } of orgs) expect((await icon(page.getByRole("link", { name: org.name }).locator("img[data-org-icon]"))).box).toEqual([36, 36]);
    offenders.push(...formatOffenders(`/orgs (${scheme})`, await auditBorders(page)));
    await shoot(page, info, `legacy-after-list-${scheme}`);
  }
  for (const { key, org, bg, size } of orgs) {
    const { data: row } = await db.from("orgs").select("icon_bg, icon_original_at").eq("id", org.id).single();
    if (bg) expect(row?.icon_bg, key).toBe(bg);
    else expect(row?.icon_bg, key).toBeTruthy();
    expect(row?.icon_original_at, key).toBeTruthy();
    const original = await db.storage.from("org-icon-originals").download(`${org.id}/original`);
    const om = await sharp(Buffer.from(await original.data!.arrayBuffer())).metadata();
    expect([om.width, om.height], key).toEqual(size);
  }
  // Filled edge to edge: the corner pixel is the artwork or its own background, opaque, in dark mode.
  await page.emulateMedia({ colorScheme: "dark" });
  for (const { key, org } of orgs.slice(0, 2)) {
    await page.goto(org.url);
    expect((await icon(headerIcon(page))).corner[3], key).toBe(255);
  }

  // Redigera ikon opens on the old logo (now the original) with the crop and background it got.
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(`${orgs[2].org.url}?flik=installningar&del=foreningen`);
  await page.waitForLoadState("networkidle");
  await details(page).getByRole("button", { name: "Redigera ikon" }).click();
  const stage = page.getByRole("dialog", { name: "Redigera ikon" }).getByRole("group", { name: "Utsnitt" });
  await expect(stage).toHaveAttribute("data-source-size", `${orgs[2].size[0]}x${orgs[2].size[1]}`);
  const { data: saved } = await db.from("orgs").select("icon_crop").eq("id", orgs[2].org.id).single();
  expect(await crop(stage)).toEqual(saved!.icon_crop);
  expect(offenders, "double borders").toEqual([]);
});

test("org icon: no icon shows the monogram, a square on a tint", async ({ page, seedOrg }) => {
  const org = await seedOrg({ name: `Ödla ${Date.now().toString(36)}` });
  await page.goto("/orgs");
  const mono = page.getByRole("link", { name: org.name }).locator("[data-org-monogram]");
  await expect(mono).toHaveText("Ö");
  const box = await mono.boundingBox();
  expect([Math.round(box!.width), Math.round(box!.height)]).toEqual([36, 36]);
});
