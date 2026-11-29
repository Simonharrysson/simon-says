import AxeBuilder from "@axe-core/playwright";
import { chromium } from "@playwright/test";
const browser = await chromium.launch();
for (const scheme of ["light", "dark"] as const) {
  const page = await (await browser.newContext({ viewport: { width: 390, height: 900 }, colorScheme: scheme, reducedMotion: "reduce" })).newPage();
  for (const v of ["live", "live-folder-notice", "live-error", "live-test-playback", "live-docless"]) {
    await page.goto(`http://127.0.0.1:3177/design?vy=${v}`);
    await page.waitForLoadState("networkidle");
    const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).exclude("nextjs-portal").analyze();
    const bad = violations.filter((x) => x.impact === "serious" || x.impact === "critical" || x.impact === "moderate");
    console.log(v, scheme, bad.map((x) => `${x.impact} ${x.id} ${x.nodes.map((n) => n.target.join(" ")).slice(0, 2).join(" | ")}`));
  }
}
await browser.close();
