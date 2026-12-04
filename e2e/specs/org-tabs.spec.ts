import type { Page } from "@playwright/test";
import { expect, expectAccessible, seedMeeting, test } from "../fixtures";

/** Nothing wider than the screen (no sideways scrolling at 390 px). */
async function expectNoOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, "horizontal overflow in px").toBeLessThanOrEqual(0);
}

// The förening page's tabs (Möten; admins also Inställningar; no tab bar for Möten alone) and the meeting cards:
// the title as the hero with the date above it and up to three takeaways, newest first, five
// shown and the rest under "Visa fler", Testmöten folded away under "Visa testmöten".

test("tabs: an admin sees Möten and Inställningar, a member Möten alone (no tab bar) @phone", async ({ page, seedOrg, newEmail, signedIn }) => {
  const member = newEmail("medlem");
  const org = await seedOrg({ members: [member], people: ["Erik Lund"] });

  await page.goto(org.url);
  const tabs = page.getByRole("navigation", { name: "Organisationens vyer" });
  await expect(tabs.getByRole("link")).toHaveText(["Möten", "Inställningar"]);
  await expect(tabs.getByRole("link", { name: "Möten" })).toHaveAttribute("aria-current", "page");
  // Möten holds the meetings only: no admin panels.
  await expect(page.getByRole("heading", { name: "Radera organisationen" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Mötesformat" })).toHaveCount(0);

  await tabs.getByRole("link", { name: "Inställningar" }).click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}\\?flik=installningar$`));
  await expect(tabs.getByRole("link", { name: "Inställningar" })).toHaveAttribute("aria-current", "page");
  // The sections' sub-nav; Organisationen opens first (one set of words for every org, PR E).
  const sections = page.getByRole("navigation", { name: "Inställningarnas delar" });
  // Fler funktioner is no section of its own: closed by default under the sections.
  await expect(sections.getByRole("link")).toHaveText(["Organisationen", "Medlemmar", "Möten", "Efter mötet", "Radera"]);
  await expect(page.getByRole("button", { name: /^Fler funktioner/ })).toHaveAttribute("aria-expanded", "false");
  await expect(sections.getByRole("link", { name: "Organisationen", exact: true })).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("heading", { name: "Namn, ikon och om oss", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Mötesformat", exact: true })).toHaveCount(0);
  await expectNoOverflow(page);

  await sections.getByRole("link", { name: "Medlemmar", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}\\?flik=installningar&del=styrelsen$`));
  await expect(page.getByRole("heading", { name: "Medlemmar", exact: true })).toBeVisible();
  // Back to the tab as first opened (no `del`): Organisationen again, then forward to the members.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}\\?flik=installningar$`));
  await expect(sections.getByRole("link", { name: "Organisationen", exact: true })).toHaveAttribute("aria-current", "true");
  await page.goForward();
  await expect(sections.getByRole("link", { name: "Medlemmar", exact: true })).toHaveAttribute("aria-current", "true");
  // One board list: the named person and the two accounts (nobody has named them yet).
  const board = page.getByRole("list", { name: "Medlemmar", exact: true });
  await expect(board.getByRole("listitem")).toHaveCount(3);
  await expect(board.getByRole("listitem").filter({ hasText: member }).getByRole("button", { name: "Gör till admin" })).toBeVisible();
  await expectAccessible(page);
  await expectNoOverflow(page);

  // An old link to the settings' place on the long page lands on the section that holds it now.
  await page.goto(`${org.url}#sammanfattning`);
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}\\?flik=installningar&del=efter-motet$`));
  await expect(page.getByRole("group", { name: "Sammanfattning efter mötet" })).toBeVisible();

  // A member: Möten only, so no tab bar; ?flik=installningar is Möten for them.
  const other = await signedIn(member, org.url);
  const theirTabs = other.page.getByRole("navigation", { name: "Organisationens vyer" });
  await expect(theirTabs).toHaveCount(0);
  await expect(other.page.getByRole("heading", { name: "Personer" })).toBeVisible();
  await expect(other.page.getByRole("button", { name: "Lämna organisationen" })).toBeVisible();
  await other.page.goto(`${org.url}?flik=installningar`);
  await expect(other.page.getByRole("heading", { name: "Personer" })).toBeVisible();
  await expect(other.page.getByRole("heading", { name: "Radera organisationen" })).toHaveCount(0);
  await expectAccessible(other.page);
});

test("Inställningar's sections: a deep link opens one, the sub-nav switches at once, back and the tab keep it @phone", async ({ page, seedOrg }) => {
  const org = await seedOrg({ people: ["Erik Lund"] });

  // A deep link to a section.
  await page.goto(`${org.url}?flik=installningar&del=moten`);
  const tabs = page.getByRole("navigation", { name: "Organisationens vyer" });
  const sections = page.getByRole("navigation", { name: "Inställningarnas delar" });
  await expect(tabs.getByRole("link", { name: "Inställningar" })).toHaveAttribute("aria-current", "page");
  await expect(sections.getByRole("link", { name: "Möten" })).toHaveAttribute("aria-current", "true");
  for (const name of ["Mötesdokument", "Under mötet", "Röster"]) {
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole("heading", { name: "Radera organisationen" })).toHaveCount(0);
  await expectAccessible(page);

  // A click shows another section and records it in the URL; back returns.
  await sections.getByRole("link", { name: "Radera" }).click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}\\?flik=installningar&del=radera$`));
  await expect(page.getByRole("heading", { name: "Radera organisationen" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Under mötet" })).toHaveCount(0);
  // Fler funktioner never sits under Radera.
  await expect(page.getByRole("button", { name: /^Fler funktioner/ })).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/del=moten$/);
  await expect(sections.getByRole("link", { name: "Möten" })).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("heading", { name: "Under mötet", exact: true })).toBeVisible();

  // Reloadable.
  await page.reload();
  await expect(sections.getByRole("link", { name: "Möten" })).toHaveAttribute("aria-current", "true");

  // Away to Möten and back by the tab: the section is kept.
  await tabs.getByRole("link", { name: "Möten" }).click();
  await expect(tabs.getByRole("link", { name: "Möten" })).toHaveAttribute("aria-current", "page");
  await tabs.getByRole("link", { name: "Inställningar" }).click();
  await expect(tabs.getByRole("link", { name: "Inställningar" })).toHaveAttribute("aria-current", "page");
  await expect(sections.getByRole("link", { name: "Möten" })).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("heading", { name: "Under mötet", exact: true })).toBeVisible();
});

test("meeting list: titles, takeaways, five shown, Testmöten folded @phone", async ({ page, seedOrg, db }) => {
  const org = await seedOrg();
  const ids: string[] = [];
  // Seven real meetings, a day apart (newest first: m0 … m6), and two Testmöten.
  for (let i = 0; i < 7; i++) {
    const items = i === 0 ? [{ section: "decision" as const, text: "Budgeten är 5 000 kr" }, { section: "action" as const, text: "Boka lokalen" }, { section: "action" as const, text: "Skicka inbjudan" }] : [];
    ids.push((await seedMeeting(db, org, { daysAgo: i + 1, items })).id);
  }
  const tests = [await seedMeeting(db, org, { daysAgo: 0.5 }), await seedMeeting(db, org, { daysAgo: 9 })];
  await db.from("meetings").update({ is_test: true }).in("id", tests.map((m) => m.id));
  await db.from("meetings").update({ title: "Budget och prova-på-kväll" }).eq("id", ids[0]);
  // The notes' title wins over the calendar event's (a recurring "Lunchmöte" would name every card the
  // same); the calendar event's names a meeting without one; an agenda gives a fallback title.
  await db.from("meetings").update({ title: "Lokal och hyra", calendar_event: { title: "Styrelsemöte november", expected: [], declined: [] } }).eq("id", ids[1]);
  await db.from("meetings").update({ agenda_labels: { "ag-1": "Godkänn dagordning", "ag-2": "Ekonomi", "ag-3": "Spelkväll" }, agenda_roles: { "ag-1": "procedural", "ag-2": "topic", "ag-3": "topic" } }).eq("id", ids[2]);
  await db.from("meetings").update({ title: null, calendar_event: { title: "Styrelsemöte december", expected: [], declined: [] } }).eq("id", ids[3]);

  await page.goto(org.url);
  const list = page.getByRole("list", { name: "Möten" });
  await expect(list.getByRole("listitem")).toHaveCount(5);
  const first = list.getByRole("listitem").nth(0);
  await expect(first).toContainText("Budget och prova-på-kväll");
  // The card's takeaways: the decision first, then the tasks (the notes only: no AI summary here).
  await expect(first.locator("[data-takeaway]")).toHaveText(["Beslut: Budgeten är 5 000 kr", "Uppgift: Boka lokalen", "Uppgift: Skicka inbjudan"]);
  // A finished meeting's title opens its page in the app.
  await expect(first.getByRole("link", { name: "Budget och prova-på-kväll" })).toHaveAttribute("href", `/orgs/${org.id}/mote/${ids[0]}`);
  await expect(list.getByRole("listitem").nth(1)).toContainText("Lokal och hyra");
  await expect(list.getByRole("listitem").nth(1)).not.toContainText("Styrelsemöte november");
  await expect(list.getByRole("listitem").nth(2)).toContainText("Ekonomi och spelkväll");
  await expect(list.getByRole("listitem").nth(3)).toContainText("Styrelsemöte december");
  // No Testmöte among them.
  await expect(list.getByText("Testmöte")).toHaveCount(0);

  await page.getByText("Visa fler (2)").click();
  await expect(page.getByRole("list", { name: "Äldre möten" }).getByRole("listitem")).toHaveCount(2);

  await page.getByText("Visa testmöten (2)").click();
  const testList = page.getByRole("list", { name: "Testmöten" });
  await expect(testList.getByRole("listitem")).toHaveCount(2);
  await expect(testList.getByRole("listitem").first()).toContainText("Testmöte");
  await expectAccessible(page);
  await expectNoOverflow(page);
});

test("tabs switch in place: the URL follows ?flik=, a visited tab keeps its state, back works", async ({ page, seedOrg, db }) => {
  const org = await seedOrg();
  for (let i = 0; i < 7; i++) await seedMeeting(db, org, { daysAgo: i + 1 });

  await page.goto(org.url);
  const tabs = page.getByRole("navigation", { name: "Organisationens vyer" });
  // State on Möten: the older meetings unfolded.
  await page.getByText("Visa fler (2)").click();
  const older = page.getByRole("list", { name: "Äldre möten" });
  await expect(older).toBeVisible();

  await tabs.getByRole("link", { name: "Inställningar" }).click();
  await expect(tabs.getByRole("link", { name: "Inställningar" })).toHaveAttribute("aria-current", "page");
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}\\?flik=installningar$`));
  await expect(older).toBeHidden();

  // Back on Möten: the same list, still unfolded (kept, not re-rendered from scratch).
  await tabs.getByRole("link", { name: "Möten" }).click();
  await expect(tabs.getByRole("link", { name: "Möten" })).toHaveAttribute("aria-current", "page");
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}$`));
  await expect(older).toBeVisible();
  await expect(older.getByRole("listitem")).toHaveCount(2);

  // Browser back returns to Inställningar.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}\\?flik=installningar$`));
  await expect(tabs.getByRole("link", { name: "Inställningar" })).toHaveAttribute("aria-current", "page");
  await expectAccessible(page);
});
