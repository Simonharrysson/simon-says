import { chromium } from "playwright";
const out = process.env.OUT;
const views = process.argv.slice(2);
const browser = await chromium.launch({ channel: "chrome" });
for (const vy of views) for (const [w, h] of [[390, 844], [1440, 900]]) for (const scheme of ["light", "dark"]) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, locale: "sv-SE", timezoneId: "Europe/Stockholm" });
  const page = await ctx.newPage();
  for (let k = 0; k < 3; k++) { try { await page.goto(`http://localhost:3231/design?vy=${vy}`, { waitUntil: "load", timeout: 90000 }); break; } catch (e) { console.log("retry", vy); } }
  await page.addStyleTag({ content: "nextjs-portal{display:none!important}" });
  await page.locator("[data-slot=card][data-hero]").first().waitFor({ timeout: 60000 }); await page.waitForTimeout(800);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const card = page.locator('[data-slot="card"][data-hero]').first();
  await card.screenshot({ path: `${out}/${vy}-${w}-${scheme}.png` });
  console.log(vy, w, scheme, "overflow", over);
  await ctx.close();
}
await browser.close();
