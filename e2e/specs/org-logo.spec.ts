import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import { auditBorders, formatOffenders } from "../border-audit";
import { expect, test } from "../fixtures";

// The förening's logo tile (OrgLogo): no border or ring (no double borders inside a card), a light
// tile in dark mode so dark artwork on a transparent PNG stays readable, and the whole image kept
// (a wide wordmark is fitted into the square, never centre-cropped). The fixtures are fictional,
// generated logos: dark artwork on transparency, and a 4:1 wordmark.

const fixture = (name: string) => fileURLToPath(new URL(`../../fixtures/logos/${name}`, import.meta.url));

/** The tile's look: background luminance (0–1), padding, and whether it draws any line. */
async function tile(logo: Locator) {
  await logo.scrollIntoViewIfNeeded(); // list tiles load lazily
  await expect(logo).toBeVisible();
  // The image has loaded (a broken one would also be "visible").
  await expect.poll(() => logo.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  return logo.evaluate((el: HTMLImageElement) => {
    const cs = getComputedStyle(el);
    const [r, g, b] = (cs.backgroundColor.match(/[\d.]+/g) ?? ["0", "0", "0"]).map(Number);
    const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const box = el.getBoundingClientRect();
    return {
      luminance: 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b),
      padding: parseFloat(cs.paddingTop),
      border: parseFloat(cs.borderTopWidth),
      shadow: cs.boxShadow,
      fit: cs.objectFit,
      width: Math.round(box.width),
      height: Math.round(box.height),
      natural: { width: el.naturalWidth, height: el.naturalHeight },
    };
  });
}

async function upload(page: Page, orgUrl: string, file: string) {
  await page.goto(`${orgUrl}?flik=installningar&del=foreningen`);
  const section = page.locator("section", { has: page.getByRole("heading", { name: "Namn, logga och om oss" }) });
  const input = section.locator('input[type="file"]');
  // A file picked before React hydrates the input is lost (no onChange): wait for its props.
  await page.waitForLoadState("networkidle");
  await expect.poll(() => input.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps")))).toBe(true);
  await input.setInputFiles(fixture(file));
  const preview = section.locator("img[data-org-logo]");
  await expect(preview).toHaveAttribute("src", /\/api\/orgs\/.+\/logo\?v=/);
  return preview;
}

test("org logo: a dark transparent logo sits on a light tile in dark mode, no border, same size @phone", async ({ page, seedOrg }) => {
  const org = await seedOrg();
  await page.emulateMedia({ colorScheme: "dark" });
  const offenders: string[] = [];

  // Inställningar › Föreningen: the upload preview.
  const preview = await upload(page, org.url, "dark-transparent.png");
  const p = await tile(preview);
  expect(p.luminance, "the preview tile is light in dark mode").toBeGreaterThan(0.8);
  expect(p.padding).toBeGreaterThan(0);
  expect(p.border).toBe(0);
  expect(p.shadow).toBe("none");
  expect(p.fit).toBe("contain");
  offenders.push(...formatOffenders("installningar (dark)", await auditBorders(page)));

  // The förening header.
  await page.goto(org.url);
  const header = page.locator("header").filter({ has: page.getByRole("heading", { level: 1 }) }).locator("img[data-org-logo]");
  const h = await tile(header);
  expect(h.luminance).toBeGreaterThan(0.8);
  expect(h.padding).toBeGreaterThan(0);
  expect([h.border, h.shadow]).toEqual([0, "none"]);
  expect([h.width, h.height]).toEqual([48, 48]);
  offenders.push(...formatOffenders(`${org.url} (dark)`, await auditBorders(page)));

  // The list on /orgs.
  await page.goto("/orgs");
  const row = page.getByRole("link", { name: org.name }).locator("img[data-org-logo]");
  const l = await tile(row);
  expect(l.luminance).toBeGreaterThan(0.8);
  expect([l.border, l.shadow]).toEqual([0, "none"]);
  expect([l.width, l.height]).toEqual([36, 36]);
  offenders.push(...formatOffenders("/orgs (dark)", await auditBorders(page)));

  // Light mode: the same size, a quiet tint, still no line.
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto(org.url);
  const light = await tile(header);
  expect([light.width, light.height]).toEqual([48, 48]);
  expect([light.border, light.shadow]).toEqual([0, "none"]);
  offenders.push(...formatOffenders(`${org.url} (light)`, await auditBorders(page)));

  expect(offenders, "double borders (box in a box, or lines that touch)").toEqual([]);
});

test("org logo: a wide wordmark is stored whole (never cropped) and gets a wider tile, at most 3:1", async ({ page, seedOrg, db }) => {
  const org = await seedOrg();
  await page.emulateMedia({ colorScheme: "dark" });
  const preview = await upload(page, org.url, "wide-wordmark.png");
  const p = await tile(preview);
  // The fixture is 1200×300: stored at 256×64, aspect kept.
  expect(p.natural).toEqual({ width: 256, height: 64 });
  expect(p.fit).toBe("contain");
  expect(p.luminance).toBeGreaterThan(0.8);
  await expect(page.getByText("Hela loggan syns, inget beskärs.")).toBeVisible();
  // The preview follows the logo's shape too (128 px high, up to 3:1), now and after a reload.
  expect([p.width, p.height]).toEqual([384, 128]);
  await page.reload();
  const again = await tile(page.locator("section", { has: page.getByRole("heading", { name: "Namn, logga och om oss" }) }).locator("img[data-org-logo]"));
  expect([again.width, again.height]).toEqual([384, 128]);

  await page.goto(org.url);
  const header = page.locator("header").filter({ has: page.getByRole("heading", { level: 1 }) }).locator("img[data-org-logo]");
  // The route read the shape from the stored bytes (4:1); the tile follows it, capped at 3:1.
  const { data } = await db.from("orgs").select("logo_aspect").eq("id", org.id).single();
  expect(data?.logo_aspect).toBeCloseTo(4, 3);
  const h = await tile(header);
  expect([h.width, h.height]).toEqual([144, 48]);
  expect(h.natural).toEqual({ width: 256, height: 64 });
  expect(h.luminance).toBeGreaterThan(0.8);
  expect([h.border, h.shadow]).toEqual([0, "none"]);
  // The width is in the server HTML (no layout shift): the attribute, before any image loads.
  await expect(header).toHaveAttribute("width", "144");

  await page.goto("/orgs");
  const row = page.getByRole("link", { name: org.name }).locator("img[data-org-logo]");
  const l = await tile(row);
  // List rows: a fixed 72×36 slot; a wide logo fills it.
  expect([l.width, l.height]).toEqual([72, 36]);
  // Every name starts at the same x, whatever the logo's shape (or no logo).
  const xs = await page
    .locator('ul[aria-labelledby="orgs-title"] > li')
    .evaluateAll((items) => items.map((li) => Math.round(li.querySelector("a > span:not([aria-hidden]):not([style])")?.getBoundingClientRect().left ?? -1)));
  expect(xs.length).toBeGreaterThan(1);
  expect(new Set(xs).size, `title x per row: ${xs.join(", ")}`).toBe(1);
  expect(await auditBorders(page)).toEqual([]);
});
