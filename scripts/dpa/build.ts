// Renders scripts/dpa/bitradesavtal.html to public/bitradesavtal.pdf (A4, with the template mark
// and page numbers on every page). Run after changing the text: `npm run build-dpa`, and commit
// both files. Uses the Chromium that Playwright already installs for e2e.
import { chromium } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, "bitradesavtal.html");
const out = join(here, "..", "..", "public", "bitradesavtal.pdf");

const small = "font-family: Helvetica, Arial, sans-serif; font-size: 7.5pt; color: #666; width: 100%; padding: 0 20mm;";

async function main(): Promise<void> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`file://${source}`, { waitUntil: "load" });
    await page.pdf({
      path: out,
      format: "A4",
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: true,
      headerTemplate: `<div style="${small} text-align: right;">Mall – granskas innan underskrift</div>`,
      footerTemplate: `<div style="${small} display: flex; justify-content: space-between;"><span>Personuppgiftsbiträdesavtal · Simon Says · Harrysson &amp; Company AB</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`,
      tagged: true,
      outline: true,
    });
    console.log(`wrote ${out}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
