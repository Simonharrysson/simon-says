import { auditBorders, formatOffenders } from "../border-audit";
import { expect, expectAccessible, seedMeeting, test } from "../fixtures";

// The Möten tab as meeting cards (lib/meetings/takeaways.ts): the meeting's own title for every
// viewer (never the AI summary's); the AI summary's lines (0085) for a viewer who may read the
// transcript, else the notes'; who was there; at most three
// takeaways, decisions first; the card opens the meeting page. The old Kunder tab's link lands
// here. Fictional data only.

test("meeting cards: the meeting's own title, the AI takeaways, who was there, the card opens the meeting; ?flik=kunder lands on Möten @phone", async ({ page, seedOrg, db }) => {
  const org = await seedOrg();
  // An older meeting with notes only.
  const old = await seedMeeting(db, org, {
    daysAgo: 40,
    items: [
      { section: "action", text: "Boka lokalen", owner: "Erik Lund" },
      { section: "decision", text: "Höstfesten hålls i Kårhuset" },
    ],
  });
  await db.from("meetings").update({ title: "Lokalen och höstfesten" }).eq("id", old.id);
  // A newer one with the AI summary (the admin may read the transcript: the förening shares it).
  const recent = await seedMeeting(db, org, { daysAgo: 2, items: [{ section: "decision", text: "Ett beslut i anteckningarna" }] });
  await db.from("meetings").update({ title: "Budget och kassa" }).eq("id", recent.id);
  await db.from("note_items").insert({ meeting_id: recent.id, id: "a1", section: "attendees", kind: "attendee", text: "Anna Berg, Erik Lund, Sara Holm, Nils Ek, Lo Dahl", position: 9 });
  const summary = {
    v: 1,
    locale: "sv",
    title: "Rådgivningsmöte med Kvarnbacken – budget, kassa och lokal",
    gist: "Budgeten gicks igenom och lokalen bestämdes.",
    topics: [{ name: "Kassan", minutes: 4, bullets: ["Nytt kassasystem i januari"] }],
    decisions: ["Budgeten för våren är 18 000 kr"],
    tasks: [],
    openQuestions: [],
    talk: [],
    durationSeconds: 3600,
    generatedAt: new Date().toISOString(),
  };
  const ins = await db.from("meeting_ai_summaries").insert({ meeting_id: recent.id, summary });
  expect(ins.error).toBeNull();

  await page.goto(`${org.url}?flik=kunder`);
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}$`));
  const tabs = page.getByRole("navigation", { name: "Organisationens vyer" });
  await expect(tabs.getByRole("link", { name: "Möten" })).toHaveAttribute("aria-current", "page");
  await expect(tabs.getByRole("link", { name: "Kunder" })).toHaveCount(0);
  // Översikt is gone too (goals removed): its old link lands on Möten as well.
  await page.goto(`${org.url}?flik=oversikt`);
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}$`));
  await expect(tabs.getByRole("link", { name: "Möten" })).toHaveAttribute("aria-current", "page");
  await expect(tabs.getByRole("link", { name: "Översikt" })).toHaveCount(0);

  const list = page.getByRole("list", { name: "Möten" });
  await expect(list.getByRole("article")).toHaveCount(2);
  // One meeting, one title: its own, never the stored AI title.
  const card = list.getByRole("article", { name: "Budget och kassa" });
  await expect(page.getByText(summary.title)).toHaveCount(0);
  await expect(card).toBeVisible();
  await expect(card.locator("[data-takeaway]")).toHaveText([
    "Beslut: Budgeten för våren är 18 000 kr",
    "Sammanfattning: Budgeten gicks igenom och lokalen bestämdes.",
    "Diskussion: Nytt kassasystem i januari",
  ]);
  // The notes are not mixed into the summary's lines.
  await expect(card).not.toContainText("Ett beslut i anteckningarna");
  // Three names and "+2"; all five for a screen reader.
  await expect(card).toContainText("Anna Berg, Erik Lund, Sara Holm +2");
  await expect(card.getByText("Närvarande: Anna Berg, Erik Lund, Sara Holm, Nils Ek, Lo Dahl")).toBeAttached();
  // Notes only: decisions first, then (fewer than three) the task, short.
  const older = list.getByRole("article", { name: "Lokalen och höstfesten" });
  await expect(older.locator("[data-takeaway]")).toHaveText(["Beslut: Höstfesten hålls i Kårhuset", "Uppgift: Erik: Boka lokalen"]);
  // Quiet month headers, one per month (visual only).
  await expect(page.locator("[data-month]")).toHaveCount(2);
  // Only certain claims.
  await expect(page.getByText(/Försenat|Snart|Väntar på dig/)).toHaveCount(0);
  await expectAccessible(page);
  expect(formatOffenders("moten-kort", await auditBorders(page))).toEqual([]);

  // The card opens the meeting page.
  await card.getByRole("link", { name: "Budget och kassa" }).click();
  // The meeting page says the same title.
  await expect(page.getByRole("heading", { level: 1, name: "Budget och kassa" })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}/mote/${recent.id}$`));
});

test("meeting cards: empty state @phone", async ({ page, seedOrg }) => {
  const org = await seedOrg();
  await page.goto(org.url);
  await expect(page.getByText("Inga möten än")).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(0);
  expect(formatOffenders("moten-tomt", await auditBorders(page))).toEqual([]);
});
