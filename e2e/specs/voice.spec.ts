import type { Page } from "@playwright/test";
import { auditBorders, formatOffenders } from "../border-audit";
import { APP_URL, FAKE_URL } from "../env";
import { fakeVoiceWav } from "../fake-voice";
import { expect, expectAccessible, test } from "../fixtures";

// Röster (0081): Konto → "Din röst" (consent, reading the sentences, done, delete) and a live meeting
// naming a speaker by their recognised voice. pyannote is the fake (e2e/fakes/pyannote.ts): no paid
// call, no real voice. The browser's microphone reads a synthetic voice with a pause every 5 s
// (e2e/fake-voice.ts), and the fake ElevenLabs "hears" the sentences as they are read, so the words
// light up as in real life.

test.use({
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required", `--use-file-for-fake-audio-capture=${fakeVoiceWav()}`],
  },
});

const section = (page: Page) => page.getByRole("region", { name: "Din röst", exact: true });

async function enrol(page: Page, opts: { test?: boolean } = {}) {
  // A fresh load (a hash-only goto from Konto itself would not reload): the link opens the section.
  await page.goto("/orgs");
  await page.goto("/installningar#rost");
  const s = section(page);
  await expect(page.getByRole("button", { name: "Din röst", exact: true })).toHaveAttribute("aria-expanded", "true");
  const start = s.getByRole("button", { name: "Spela in min röst" });
  await expect(start).toBeDisabled();
  expect(formatOffenders("Din röst (none)", await auditBorders(page)), "double borders").toEqual([]);
  await s.getByRole("checkbox", { name: /Jag godkänner att mitt röstavtryck sparas/ }).check();
  await start.click();
  await expect(s.getByText(/^Spelar in · 0:\d\d$/)).toBeVisible();
  const step = s.locator('li[aria-current="step"]');
  await expect(step).toContainText("Simon Says lyssnar på mötet");
  const done = s.getByRole("button", { name: "Klar", exact: true });
  await expect(done).toBeDisabled();
  // The words light up as they are heard (the live transcript), never ahead of it.
  await expect(step.locator('[data-word="now"]')).toBeVisible({ timeout: 10_000 });
  expect(formatOffenders("Din röst (recording)", await auditBorders(page)), "double borders").toEqual([]);
  // Read on: the next sentences take over, and the last one ends the recording by itself.
  await expect(step).toContainText("Beslut hamnar hos rätt person", { timeout: 15_000 });
  await expect(step).toContainText("My voice is mine", { timeout: 20_000 });
  await expect(s.getByText("Simon Says känner igen din röst")).toBeVisible({ timeout: 40_000 });
  expect(formatOffenders("Din röst (done)", await auditBorders(page)), "double borders").toEqual([]);

  // "Testa": offered right after, optional. Skipped, it is gone; taken, three short sentences are
  // checked against this voice only (the fake pyannote answers 92, shown as 90).
  await expect(s.getByText("Testa om Simon Says känner igen dig")).toBeVisible();
  if (!opts.test) {
    await s.getByRole("button", { name: "Hoppa över" }).click();
    await expect(s.getByText("Testa om Simon Says känner igen dig")).toBeHidden();
    return;
  }
  await s.getByRole("button", { name: "Testa", exact: true }).click();
  await expect(s.getByText(/^Spelar in · 0:\d\d$/)).toBeVisible();
  await expect(step).toContainText("Hej Simon Says, det är jag");
  expect(formatOffenders("Din röst (test recording)", await auditBorders(page)), "double borders").toEqual([]);
  // Read to the end (the words followed, or sentence by sentence on the pauses), it stops by itself.
  await expect(s.getByText("Det var du! ✓")).toBeVisible({ timeout: 45_000 });
  // The exact score is never shown: 92 is "90 % säker".
  await expect(s.getByText("90 % säker")).toBeVisible();
  expect(formatOffenders("Din röst (tested)", await auditBorders(page)), "double borders").toEqual([]);
}

test("Konto: Din röst — consent first, read the sentences, recognised, then Ta bort min röst @phone", async ({ signedIn, newEmail, db }, info) => {
  test.setTimeout(90_000);
  const email = newEmail("rost");
  const { page } = await signedIn(email, "/installningar");
  if (info.project.name === "phone") await page.setViewportSize({ width: 390, height: 844 });
  await expect(section(page).getByText("Inte inlagd")).toBeVisible();

  await enrol(page, { test: true });
  await expectAccessible(page);
  const calls = (await (await fetch(`${FAKE_URL}/__e2e/pyannote/calls`)).json()) as { kind: string; url?: string; labels?: string[]; webhook?: string }[];
  expect(calls.some((c) => c.kind === "voiceprint" && c.url?.startsWith("media://enrol-"))).toBe(true);

  // Stored (encrypted, never readable by the user), and the header says so after a reload.
  const { data: users } = await db.auth.admin.listUsers({ perPage: 1000 });
  const me = users.users.find((u) => u.email === email)!;
  // The test clip went as a temporary upload, against exactly this user's voiceprint (one label,
  // theirs), with no webhook. The fake's call list is shared by the whole run: only ours counted.
  const mine = calls.filter((c) => c.kind === "identify" && c.url?.startsWith("media://test-") && c.labels?.includes(me.id));
  expect(mine.length).toBeGreaterThan(0);
  for (const c of mine) {
    expect(c.labels).toEqual([me.id]);
    expect(c.webhook).toBeUndefined();
  }
  const { data: row } = await db.from("voice_profiles").select("voiceprint_enc, consent_version").eq("user_id", me.id).single();
  expect(row!.voiceprint_enc).toMatch(/^v1:/);
  // The URL still has #rost: the reload opens the section again.
  await page.reload();
  await expect(page.getByRole("button", { name: "Din röst", exact: true })).toHaveAttribute("aria-expanded", "true");
  await expect(section(page).getByText("Simon Says känner igen din röst")).toBeVisible();

  // Ta bort min röst: confirmed, gone at once.
  await section(page).getByRole("button", { name: "Ta bort min röst" }).click();
  await page.getByRole("dialog", { name: "Ta bort din röst?" }).getByRole("button", { name: "Ta bort min röst" }).click();
  await expect(page).toHaveURL(/rost=borttagen/);
  await expect(section(page).getByText("Din röst är borttagen. Simon Says känner inte längre igen dig.")).toBeVisible();
  expect((await db.from("voice_profiles").select("user_id").eq("user_id", me.id)).data).toHaveLength(0);
});

test("a live meeting names a speaker by their recognised voice", async ({ seedOrg, signedIn, newEmail, request, db }) => {
  test.setTimeout(150_000);
  const email = newEmail("rost-live");
  const org = await seedOrg({ admin: email });
  const { page } = await signedIn(email, "/installningar");
  // The name a recognised voice gets is the person's in the förening (never the e-mail address).
  const { data: users } = await db.auth.admin.listUsers({ perPage: 1000 });
  const me = users.users.find((u) => u.email === email)!;
  const { data: linked } = await db.from("people").update({ name: "Rut Röst" }).eq("org_id", org.id).eq("member_user_id", me.id).select("id");
  if (!linked?.length) await db.from("people").insert({ org_id: org.id, name: "Rut Röst", member_user_id: me.id });
  await enrol(page);

  await page.goto(org.url);
  await page.getByRole("link", { name: /^Starta mötet?$/ }).first().click();
  const consent = page.getByRole("checkbox", { name: "Alla i rummet vet att mötet spelas in och transkriberas, att ljudet sparas i upp till 90 dagar och att de kan be om paus" });
  await expect(async () => {
    await consent.check({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await page.getByRole("button", { name: "Starta mötet" }).click();
  await expect(page.getByRole("heading", { name: "Namnrunda" })).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Hoppa över" }).click();

  // Some talk, then Paus: the chunk uploads at once and goes to (fake) pyannote.
  await page.waitForTimeout(8000);
  await page.getByRole("button", { name: "Paus", exact: true }).click();
  await expect
    .poll(async () => ((await (await fetch(`${FAKE_URL}/__e2e/pyannote/calls`)).json()) as { kind: string; url?: string }[]).filter((c) => c.kind === "identify" && !c.url?.startsWith("media://")).length, {
      timeout: 30_000,
      message: "the chunk is sent for identification",
    })
    .toBeGreaterThan(0);
  // No webhook on a dev address: the cron collects the result.
  const cron = await request.get(`${APP_URL}/api/cron/finalize`, { headers: { authorization: `Bearer ${process.env.E2E_CRON_SECRET}` } });
  expect(cron.status()).toBe(200);
  await expect(page.getByText("känd röst").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Rut Röst").first()).toBeVisible();
});
