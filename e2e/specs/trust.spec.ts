import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { auditBorders, formatOffenders } from "../border-audit";
import { expect, expectAccessible, test } from "../fixtures";

// /trygghet: the trust page for a board deciding on a pilot. It renders signed out in Swedish and
// English, every section and the list of services are there, the links go where they should, axe
// is clean, no double borders, nothing wider than the screen, and the layout does not shift once
// painted. Screenshots in light and dark (SHOTS_DIR, if set).

test.use({ storageState: { cookies: [], origins: [] } });

const SECTIONS = ["Vad vi sparar", "Var det finns", "Tjänster som behandlar data", "Vem ser vad", "Radera", "Hur länge", "Kryptering", "AI-träning", "Kontakt"];
const PROCESSORS = ["ElevenLabs", "Anthropic (Claude)", "Google", "Supabase", "Vercel", "Resend"];

for (const width of [390, 1440]) {
  test(`/trygghet renders, is accessible and fits at ${width} px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    // Record layout shifts from the first paint on.
    await page.addInitScript(() => {
      (window as unknown as { __cls: number }).__cls = 0;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) {
          if (!e.hadRecentInput) (window as unknown as { __cls: number }).__cls += e.value;
        }
      }).observe({ type: "layout-shift", buffered: true });
    });
    await page.goto("/trygghet");
    await expect(page.getByRole("heading", { level: 1, name: "Trygghet" })).toBeVisible();
    for (const name of SECTIONS) await expect(page.getByRole("heading", { level: 2, name, exact: true })).toBeVisible();

    // The subprocessors: a table when wide, stacked rows on a phone; the same six either way.
    if (width >= 704) {
      const table = page.getByRole("table", { name: /Tjänster som behandlar data/ });
      await expect(table).toBeVisible();
      for (const name of PROCESSORS) await expect(table.getByRole("rowheader", { name, exact: true })).toBeVisible();
    } else {
      const list = page.getByRole("list", { name: /Tjänster som behandlar data/ });
      await expect(list).toBeVisible();
      for (const name of PROCESSORS) await expect(list.getByRole("heading", { level: 3, name, exact: true })).toBeVisible();
    }
    await expect(page.getByText("Irland (EU).").filter({ visible: true })).toBeVisible();

    // Links: Integritet, the Anthropic terms, contact, the footer's own link, and the table of contents.
    await expect(page.getByRole("main").getByRole("link", { name: "Integritet" })).toHaveAttribute("href", "/integritet");
    await expect(page.getByRole("link", { name: "kommersiella villkor" })).toHaveAttribute("href", "https://www.anthropic.com/legal/commercial-terms");
    await expect(page.getByRole("link", { name: "simon@harrysson.co" })).toHaveAttribute("href", "mailto:simon@harrysson.co");
    await expect(page.getByRole("contentinfo").getByRole("link", { name: "Trygghet" })).toHaveAttribute("href", "/trygghet");
    const toc = page.getByRole("navigation", { name: "Innehåll" });
    await toc.getByRole("link", { name: "Hur länge" }).click();
    await expect(page).toHaveURL(/#lagring$/);

    await expectAccessible(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, "horizontal overflow in px").toBeLessThanOrEqual(0);
    expect(formatOffenders("/trygghet", await auditBorders(page)), "double borders").toEqual([]);
    const cls = await page.evaluate(() => (window as unknown as { __cls: number }).__cls);
    expect(cls, "cumulative layout shift").toBe(0);

    // Light and dark, full page.
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.evaluate(() => window.scrollTo(0, 0));
      const body = await page.screenshot({ fullPage: true });
      await info.attach(`trygghet-${width}-${scheme}`, { body, contentType: "image/png" });
      for (const dir of [info.outputPath("shots"), process.env.SHOTS_DIR].filter((d): d is string => Boolean(d))) {
        mkdirSync(dir, { recursive: true });
        await page.screenshot({ fullPage: true, path: join(dir, `trygghet-${width}-${scheme}.png`) });
      }
    }
  });
}


test("/trygghet in English, and the landing links to it @phone", async ({ page, context, baseURL }) => {
  await page.goto("/");
  await expect(page.getByRole("main").getByRole("link", { name: "Trygghet" })).toHaveAttribute("href", "/trygghet");

  await context.addCookies([{ name: "lang", value: "en", url: baseURL ?? "http://127.0.0.1" }]);
  await page.goto("/trygghet");
  await expect(page.getByRole("heading", { level: 1, name: "Trust" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: "Services that process data" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expectAccessible(page);
});
