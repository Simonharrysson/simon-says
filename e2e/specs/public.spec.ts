import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { auditBorders, formatOffenders } from "../border-audit";
import { expect, expectAccessible, test } from "../fixtures";

// The public pages: they render, have no serious accessibility problems, and fit a phone.

test.use({ storageState: { cookies: [], origins: [] } });

for (const [path, heading] of [
  ["/", "Mötesanteckningar som skriver sig själva."],
  ["/ladda-ner", "Simon Says för Mac"],
  ["/login", "Logga in"],
  ["/integritet", null],
] as const) {
  test(`${path} renders and passes axe @phone`, async ({ page }) => {
    await page.goto(path);
    if (heading) await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    else await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expectAccessible(page);
    // Nothing wider than the screen (no sideways scrolling at 390 px).
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, "horizontal overflow in px").toBeLessThanOrEqual(0);
  });
}

// The landing at phone (390) and desktop (1440) width, light and dark: every section is there, the
// one primary action is the Mac download (header and hero and the closing panel all go to
// /ladda-ner/mac), the FAQ opens, the privacy section links /trygghet, and the hero's example ends
// on the sent summary (e2e runs with reduced motion: the finished meeting, still). No double
// borders, axe clean (also with the header blurred over scrolled text), nothing wider than the
// screen. Full-page screenshots go to the test's output (and SHOTS_DIR when set).
for (const width of [390, 1440]) {
  for (const scheme of ["light", "dark"] as const) {
    test(`the landing shows every section and the download at ${width} px, ${scheme}`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1, name: "Mötesanteckningar som skriver sig själva." })).toBeVisible();
      for (const name of ["Så funkar det", "Ditt möte, dina ord", "Vanliga frågor", "Låt nästa möte skriva sig självt"]) {
        await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
      }
      for (const name of ["Spela in mötet", "Få anteckningar och uppgifter", "Se vem som sa vad"]) {
        await expect(page.getByRole("heading", { level: 3, name })).toBeVisible();
      }
      await expect(page.getByText("Apple Silicon · macOS 13 eller senare · gratis under beta").first()).toBeVisible();
      // Hero and closing panel; the header's short "Ladda ner" when it fits.
      const downloads = page.getByRole("link", { name: "Ladda ner för Mac" });
      await expect(downloads).toHaveCount(2);
      for (const link of await downloads.all()) await expect(link).toHaveAttribute("href", "/ladda-ner/mac");
      await expect(page.getByRole("banner").getByRole("link", { name: "Ladda ner", exact: true })).toHaveAttribute("href", "/ladda-ner/mac");
      await expect(page.getByRole("link", { name: "Använd i webbläsaren" })).toHaveAttribute("href", "/login?next=/hem");
      await expect(page.getByText("Sammanfattning skickad", { exact: true })).toBeVisible();
      await expect(page.getByRole("term").filter({ hasText: "Ljudet sparas i 90 dagar" })).toBeVisible();
      await expect(page.getByRole("main").getByRole("link", { name: "Trygghet", exact: true })).toHaveAttribute("href", "/trygghet");
      // Nothing from the web-only landing is left.
      await expect(page.getByRole("button", { name: "Kom igång gratis" })).toHaveCount(0);

      await page.getByRole("button", { name: "Vilka Mac fungerar?" }).click();
      await expect(page.getByText("Mac med Apple Silicon (M1 eller senare) och macOS 13 eller senare.", { exact: false })).toBeVisible();
      await page.getByRole("button", { name: "Vad händer med ljudet?" }).click();
      await expect(page.getByRole("link", { name: "integritetsinformationen" })).toHaveAttribute("href", "/integritet");

      await expectAccessible(page);
      const offenders = formatOffenders("/", await auditBorders(page));
      expect(offenders, "double borders (box in a box, or lines that touch)").toEqual([]);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, "horizontal overflow in px").toBeLessThanOrEqual(0);

      for (const dir of [info.outputPath("shots"), process.env.SHOTS_DIR].filter((d): d is string => Boolean(d))) {
        mkdirSync(dir, { recursive: true });
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ fullPage: true, path: join(dir, `landing-${width}-${scheme}.png`) });
      }

      // Scrolled: the header blurs what passes under it and stays readable.
      await page.mouse.wheel(0, 1600);
      await expect(page.locator("header[data-scrolled=true]")).toBeVisible();
      await expectAccessible(page);
    });
  }
}

// The download link: a 302 to the newest arm64 DMG in the update feed, on our Blob store only,
// never cached. This reads the live feed, so it only checks where the redirect may go; parsing,
// the host and path checks, size limits and caching are covered by lib/desktop-download.test.ts.
test("/ladda-ner/mac sends the newest Mac DMG from the update feed", async ({ request }) => {
  const res = await request.get("/ladda-ner/mac", { maxRedirects: 0 });
  expect(res.status()).toBe(302);
  expect(res.headers()["cache-control"]).toContain("no-store");
  const to = res.headers()["location"];
  // The feed may be unreachable from CI; then the calm error page, never anywhere else.
  expect(to).toMatch(/^(https:\/\/ubwygyhhzx7ekxo8\.public\.blob\.vercel-storage\.com\/desktop\/mac\/SimonSays-[0-9A-Za-z.-]+-arm64\.dmg|.*\/ladda-ner\?fel=1)$/);
});

test("the download page's error state is calm and offers a retry and the browser @phone", async ({ page }) => {
  await page.goto("/ladda-ner?fel=1");
  await expect(page.getByRole("heading", { level: 1, name: "Nedladdningen går inte att hämta just nu" })).toBeVisible();
  await expect(page.getByText("Försök igen om en stund. Under tiden fungerar Simon Says i webbläsaren.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Försök igen" })).toHaveAttribute("href", "/ladda-ner/mac");
  await expect(page.getByRole("link", { name: "Använd i webbläsaren" })).toHaveAttribute("href", "/login?next=/hem");
  await expectAccessible(page);
  const res = await page.request.get("/ladda-ner?fel=1");
  expect(res.headers()["x-robots-tag"]).toBe("noindex, nofollow");
});

test("the landing's menu opens as a sheet on a phone and its links go to the sections", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByRole("button", { name: "Meny" }).click();
  const sheet = page.getByRole("dialog", { name: "Meny" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("link", { name: "Ladda ner för Mac" })).toHaveAttribute("href", "/ladda-ner/mac");
  await expectAccessible(page);
  await sheet.getByRole("link", { name: "Frågor" }).click();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/#faq$/);
  await expect(page.getByRole("heading", { level: 2, name: "Vanliga frågor" })).toBeInViewport();
});

test("the login no longer says only the starter needs an account", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByText("Alla i rummet kan vara med utan konto.")).toBeVisible();
  await expect(page.getByText("Bara den som startar mötet")).toHaveCount(0);
});

test("public pages have a description, a canonical URL and share cards", async ({ page, baseURL }) => {
  await page.goto("/");
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", /Ladda ner för Mac/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", new RegExp(`^${baseURL}/?$`));
  await expect(page.locator('meta[property="og:image"]').first()).toHaveAttribute("content", /opengraph-image/);
  await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute("content", "summary_large_image");
  const jsonLd = (await page.locator('script[type="application/ld+json"]').allTextContents()).map((s) => JSON.parse(s)["@type"]);
  expect(jsonLd).toEqual(["SoftwareApplication", "FAQPage"]);
  await expect(page.locator("html")).toHaveAttribute("lang", "sv");

  await page.goto("/integritet");
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", `${baseURL}/integritet`);
});

test("robots.txt keeps crawlers out of the app and the sitemap lists the public pages", async ({ request, baseURL }) => {
  const robots = await (await request.get("/robots.txt")).text();
  expect(robots).toContain("Disallow: /orgs");
  expect(robots).toContain("Disallow: /api/");
  expect(robots).not.toMatch(/Disallow: \/integritet/);
  // Invite links stay crawlable so their noindex header is seen.
  expect(robots).not.toMatch(/Disallow: \/join/);
  expect((await request.get("/join/e2e-no-such-code", { maxRedirects: 0 })).headers()["x-robots-tag"]).toBe("noindex, nofollow");
  const sitemap = await (await request.get("/sitemap.xml")).text();
  for (const path of ["/", "/login", "/integritet", "/status"]) expect(sitemap).toContain(`<loc>${baseURL}${path}</loc>`);
  expect(sitemap).not.toContain("/orgs");
  const og = await request.get("/opengraph-image");
  expect(og.ok()).toBe(true);
  expect(og.headers()["content-type"]).toContain("image/png");
});
