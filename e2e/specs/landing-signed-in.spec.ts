import { expect, test } from "../fixtures";

// Signed in (the shared admin): the download stays the primary action, and the way in is "Till
// appen" (→ /hem) in the header and the hero instead of Logga in / Använd i webbläsaren.
test("a signed-in visitor gets Till appen instead of the sign-in @phone", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Mötesanteckningar som skriver sig själva." })).toBeVisible();
  const toApp = page.getByRole("link", { name: "Till appen" });
  await expect(toApp.first()).toHaveAttribute("href", "/hem");
  // The hero and the closing panel; the header too where it fits (on a phone it is in the menu).
  await expect(page.getByRole("main").getByRole("link", { name: "Till appen" })).toHaveCount(2);
  for (const link of await toApp.all()) await expect(link).toHaveAttribute("href", "/hem");
  await expect(page.getByRole("link", { name: "Använd i webbläsaren" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Ladda ner för Mac" }).first()).toHaveAttribute("href", "/ladda-ner/mac");
  await expect(page.getByRole("link", { name: "Logga in", exact: true })).toHaveCount(0);
  await expect(page.getByText("Inloggad som admin@e2e.test.")).toBeVisible();
});
