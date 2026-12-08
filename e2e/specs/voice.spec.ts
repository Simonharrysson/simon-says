import type { Page } from "@playwright/test";
import { auditBorders, formatOffenders } from "../border-audit";
import { APP_URL } from "../env";
import { fakeVoiceWav } from "../fake-voice";
import { expect, expectAccessible, test } from "../fixtures";

// Röster (0081): Konto → "Din röst" (consent, reading the sentences, done, delete) and a live meeting
// naming a speaker by their recognised voice. The voiceprint is made and compared by the app itself
// (the real speaker model, lib/voice/embed.ts): no outside call, no real voice. The browser's microphone reads a synthetic voice with a pause every 5 s
// (e2e/fake-voice.ts), and the fake ElevenLabs "hears" the sentences as they are read, so the mark
// follows the reading as in real life.

test.use({
  launchOptions: {
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required", `--use-file-for-fake-audio-capture=${fakeVoiceWav()}`],
  },
});

/** The fake transcriber hears one word per this much audio (FOLLOW_WORD_S in scripts/fake-elevenlabs.ts, not importable here: it imports JSON). */
const FOLLOW_WORD_S = 0.3;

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
  // All the sentences are on screen (the reader never waits for the page); one is marked.
  await expect(s.getByText("My voice is mine, and I can delete it whenever I like.")).toBeVisible();
  await expect(s.locator('li[aria-current="step"]')).toHaveCount(1);
  expect(formatOffenders("Din röst (recording)", await auditBorders(page)), "double borders").toEqual([]);
  // Read on: the mark moves as each sentence is heard read (the live transcript), and the last one
  // ends the recording by itself.
  await expect(step).toContainText("Beslut hamnar hos rätt person", { timeout: 15_000 });
  await expect(step).toContainText("My voice is mine", { timeout: 20_000 });
  await expect(s.getByText("Simon Says känner igen din röst")).toBeVisible({ timeout: 40_000 });
  expect(formatOffenders("Din röst (done)", await auditBorders(page)), "double borders").toEqual([]);

  // "Testa": offered right after, optional. Skipped, it is gone; taken, three short sentences are
  // checked against this voice only (the same synthetic voice: recognised).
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
  // Read to the end (followed: the last sentence heard ends it; else at the end of the time), it stops by itself.
  await expect(s.getByText("Det var du! ✓")).toBeVisible({ timeout: 45_000 });
  // The exact score is never shown: only steps of ten.
  await expect(s.getByText(/^\d?\d0 % säker$/)).toBeVisible();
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
  // Stored (encrypted, never readable by the user), and the header says so after a reload.
  const { data: users } = await db.auth.admin.listUsers({ perPage: 1000 });
  const me = users.users.find((u) => u.email === email)!;
  const { data: row } = await db.from("voice_profiles").select("voiceprint_enc, consent_version, model").eq("user_id", me.id).single();
  expect(row!.voiceprint_enc).toMatch(/^v1:/);
  expect(row!.model).toBe("ecapa-voxceleb-1");
  // "Testa" kept nothing but the note that a test was made.
  expect((await db.from("voice_turns").select("user_id").eq("user_id", me.id)).data).toHaveLength(0);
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

/** What the page sends to /api/voice/enrol, hashed in the page (a Blob body is not always visible to the route). */
async function hashEnrolBodies(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __enrolBodies: string[] };
    w.__enrolBodies = [];
    const original = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input instanceof Request ? input.url : input).includes("/api/voice/enrol") && init?.body instanceof Blob) {
        const digest = await crypto.subtle.digest("SHA-256", await init.body.arrayBuffer());
        w.__enrolBodies.push(`${init.body.size}:${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}`);
      }
      return original(input, init);
    };
  });
}

const enrolBodies = (page: Page) => page.evaluate(() => (window as unknown as { __enrolBodies: string[] }).__enrolBodies);

test("the consent text changed since the page loaded: agree to the new text, and the same reading is saved", async ({ signedIn, newEmail, db }) => {
  // 2026-12-07: a deploy bumped the consent version while Simon's page (the Mac app) had the old
  // one. Every reading was refused with "consent", the page said "try a quieter room", and the
  // reading was lost. Here the page sends an older version than the server's (as such a page
  // does); the real server refuses it with its current text. The answer is then given a sentinel
  // version and text, so the test proves the page shows and sends the server's consent, not the
  // one compiled into it (under next dev the two would be the same).
  test.setTimeout(90_000);
  const email = newEmail("rost-samtycke");
  const { page } = await signedIn(email, "/installningar");
  const SENTINEL = { version: "e2e-sentinel.1", title: "Jag godkänner den nya texten", text: "Den nya texten om din röst. <link>Läs mer</link>" };
  const posts: (string | undefined)[] = [];
  let real = "";
  await hashEnrolBodies(page);
  await page.route("**/api/voice/enrol", async (route) => {
    const req = route.request();
    const headers = await req.allHeaders();
    posts.push(headers["x-voice-consent"]);
    if (posts.length === 1) {
      const res = await route.fetch({ headers: { ...headers, "x-voice-consent": "2000-01-01.1" } });
      expect(res.status()).toBe(400);
      const body = (await res.json()) as { error: string; consent: { version: string; title: string; text: string } };
      expect(body.error).toBe("consent");
      real = body.consent.version;
      expect(body.consent.text).toContain("<link>");
      await route.fulfill({ status: 400, json: { error: "consent", consent: SENTINEL } });
      return;
    }
    // Agreed to the sentinel: the real server knows only its own version.
    expect(headers["x-voice-consent"]).toBe(SENTINEL.version);
    // The first agreed send finds no connection.
    if (posts.length === 2) return route.abort("internetdisconnected");
    await route.continue({ headers: { ...headers, "x-voice-consent": real } });
  });

  await page.goto("/orgs");
  await page.goto("/installningar#rost");
  const s = section(page);
  await expect(page.getByRole("button", { name: "Din röst", exact: true })).toHaveAttribute("aria-expanded", "true");
  await s.getByRole("checkbox", { name: /Jag godkänner att mitt röstavtryck sparas/ }).check();
  await s.getByRole("button", { name: "Spela in min röst" }).click();
  const recording = s.getByText(/^Spelar in · 0:\d\d$/);
  await expect(recording).toBeVisible();
  // Read to the end: it stops by itself and is sent.
  await expect(s.getByText("Texten om din röst har uppdaterats")).toBeVisible({ timeout: 60_000 });
  await expect(s.getByText("Din inspelning är kvar, du behöver inte läsa igen.", { exact: false })).toBeVisible();
  // The server's text, unticked: never agreed for the person.
  const tick = s.getByRole("checkbox", { name: new RegExp(SENTINEL.title) });
  await expect(tick).not.toBeChecked();
  await expect(s.getByText("Den nya texten om din röst.")).toBeVisible();
  // Read in a new tab: leaving would drop the reading.
  await expect(s.getByRole("link", { name: "Läs mer" })).toHaveAttribute("target", "_blank");
  const save = s.getByRole("button", { name: "Godkänn och spara" });
  await expect(save).toBeDisabled();
  expect(formatOffenders("Din röst (reconsent)", await auditBorders(page)), "double borders").toEqual([]);
  await expectAccessible(page);
  await tick.check();
  await save.click();

  // No connection: the changed text stays on screen (never the page's older one), ticked, and
  // "Skicka igen" sends the same reading with it.
  await expect(s.getByText("Ingen kontakt med servern. Din inspelning är kvar")).toBeVisible();
  await expect(tick).toBeChecked();
  await expect(s.getByText("Den nya texten om din röst.")).toBeVisible();
  await expect(s.getByRole("checkbox", { name: /Jag godkänner att mitt röstavtryck sparas/ })).toHaveCount(0);
  const resend = s.getByRole("button", { name: "Skicka igen" });
  // Unticked, nothing can be sent.
  await tick.uncheck();
  await expect(resend).toBeDisabled();
  await tick.check();
  await resend.click();

  // Saved from the same reading: nothing read again.
  await expect(s.getByText("Simon Says känner igen din röst")).toBeVisible({ timeout: 30_000 });
  await expect(recording).toBeHidden();
  expect(posts).toEqual([expect.any(String), SENTINEL.version, SENTINEL.version]);
  const bodies = await enrolBodies(page);
  expect(bodies).toHaveLength(3);
  expect(new Set(bodies).size, "the same recording is sent each time").toBe(1);
  const { data: users } = await db.auth.admin.listUsers({ perPage: 1000 });
  const me = users.users.find((u) => u.email === email)!;
  const { data: row } = await db.from("voice_profiles").select("consent_version").eq("user_id", me.id).single();
  expect(row!.consent_version).toBe(real);
});

test("no connection when sending: the reading is kept, and Skicka igen sends it only with the box ticked", async ({ signedIn, newEmail, db }) => {
  test.setTimeout(90_000);
  const email = newEmail("rost-offline");
  const { page } = await signedIn(email, "/installningar");
  await hashEnrolBodies(page);
  let posts = 0;
  await page.route("**/api/voice/enrol", async (route) => {
    posts += 1;
    if (posts === 1) return route.abort("internetdisconnected");
    await route.continue();
  });
  await page.goto("/orgs");
  await page.goto("/installningar#rost");
  const s = section(page);
  await expect(page.getByRole("button", { name: "Din röst", exact: true })).toHaveAttribute("aria-expanded", "true");
  const tick = s.getByRole("checkbox", { name: /Jag godkänner att mitt röstavtryck sparas/ });
  await tick.check();
  await s.getByRole("button", { name: "Spela in min röst" }).click();
  const recording = s.getByText(/^Spelar in · 0:\d\d$/);
  await expect(recording).toBeVisible();
  await expect(s.getByText("Ingen kontakt med servern. Din inspelning är kvar")).toBeVisible({ timeout: 60_000 });
  const resend = s.getByRole("button", { name: "Skicka igen" });
  await expect(resend).toBeEnabled();
  // "Läs mer" opens in a new tab: leaving would drop the reading.
  await expect(s.getByRole("link", { name: "Läs mer" })).toHaveAttribute("target", "_blank");
  // Unticked after the failure: nothing can be sent.
  await tick.uncheck();
  await expect(resend).toBeDisabled();
  expect(posts).toBe(1);
  await tick.check();
  await resend.click();
  await expect(s.getByText("Simon Says känner igen din röst")).toBeVisible({ timeout: 30_000 });
  await expect(recording).toBeHidden();
  expect(posts).toBe(2);
  const bodies = await enrolBodies(page);
  expect(bodies).toHaveLength(2);
  expect(bodies[1], "the same recording is sent again").toBe(bodies[0]);
  const { data: users } = await db.auth.admin.listUsers({ perPage: 1000 });
  const me = users.users.find((u) => u.email === email)!;
  expect((await db.from("voice_profiles").select("user_id").eq("user_id", me.id)).data).toHaveLength(1);
});

test("the first words light up as they are read, even when the transcript connects late", async ({ signedIn, newEmail }) => {
  // Simon read the top of two rows before a word lit (2026-12-07): the mic's audio before the
  // transcript had connected was dropped, so its first words were never heard. Now it is held from
  // the mic's first block and sent once connected. Here the token takes 3 s to come (a slow route),
  // and the fake transcriber hears one word per FOLLOW_WORD_S of audio it is sent: if the first
  // seconds were dropped, the words lit lag seconds behind the time read.
  test.setTimeout(60_000);
  const { page } = await signedIn(newEmail("rost-start"), "/installningar");
  await page.route("**/api/voice/follow", async (route) => {
    await new Promise((r) => setTimeout(r, 3000));
    await route.continue();
  });
  // In the page: when the mic opened, and the lit word at every change (performance.now()), counted
  // from the first sentence's first word (the fake hears the sentences as one running text).
  await page.addInitScript(() => {
    const w = window as unknown as { __mic?: number; __lit: [number, number][] };
    w.__lit = [];
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (c) => {
      const stream = await gum(c);
      w.__mic ??= performance.now();
      return stream;
    };
    let last = -2;
    const tick = () => {
      const li = document.querySelector('li[aria-current="step"]');
      let at = -1;
      if (li) {
        const now = [...li.querySelectorAll("[data-word]")].findIndex((x) => x.getAttribute("data-word") === "now");
        if (now >= 0) {
          at = now;
          for (let p = li.previousElementSibling; p; p = p.previousElementSibling) at += p.querySelectorAll("[data-word]").length;
        }
      }
      if (at !== last) w.__lit.push([performance.now(), (last = at)]);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  // A fresh load (a hash-only goto from Konto would not reload, nor run the probe): the link opens the section.
  await page.goto("/orgs");
  await page.goto("/installningar#rost");
  await expect(page.getByRole("button", { name: "Din röst", exact: true })).toHaveAttribute("aria-expanded", "true");
  const s = section(page);
  await s.getByRole("checkbox", { name: /Jag godkänner att mitt röstavtryck sparas/ }).check();
  // Pressed at once: the token asked for on the tick is still on its way.
  await s.getByRole("button", { name: "Spela in min röst" }).click();
  const step = s.locator('li[aria-current="step"]');
  await expect(step).toContainText("Simon Says lyssnar på mötet");
  await expect(step.locator('[data-word="now"]')).toBeVisible({ timeout: 15_000 });
  // The held audio arrives in one go and its words light within moments: look a little later.
  await page.waitForTimeout(600);
  const { mic, lit, now } = await page.evaluate(() => {
    const w = window as unknown as { __mic: number; __lit: [number, number][] };
    return { mic: w.__mic, lit: w.__lit, now: performance.now() };
  });
  const wordMs = FOLLOW_WORD_S * 1000;
  const first = lit.find(([, i]) => i >= 0)!;
  const audioS = (first[0] - mic) / 1000;
  const reached = Math.max(...lit.map(([, i]) => i));
  // The audio from the mic's opening was heard: as many words lit as the time read allows (1.5 s
  // allowance for the audio context starting, the worklet loading and the last partial). Dropped,
  // they would be seconds behind (measured: 2–3 words lit after 4 s, where 8–9 are due).
  expect(reached, `word ${reached} lit after ${((now - mic) / 1000).toFixed(2)} s of audio`).toBeGreaterThanOrEqual(Math.floor((now - mic - 1500) / wordMs));
  // And never ahead of what was read.
  for (const [t, i] of lit.filter(([, x]) => x >= 0)) expect(i, `word ${i} lit after ${((t - mic) / 1000).toFixed(2)} s`).toBeLessThanOrEqual(Math.floor((t - mic) / wordMs) + 1);
  // Within budget: the 3 s route, the connection, and the first partial.
  expect(audioS).toBeLessThan(6);
});

test("a live meeting names a speaker by their recognised voice", async ({ seedOrg, signedIn, newEmail, request, db }) => {
  test.setTimeout(240_000);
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

  // Some talk, then Paus: the chunk uploads at once and is queued for its lines.
  await page.waitForTimeout(8000);
  await page.getByRole("button", { name: "Paus", exact: true }).click();
  await expect
    .poll(async () => (await db.from("audio_voice_jobs").select("seq").eq("status", "queued")).data?.length ?? 0, { timeout: 30_000, message: "the chunk is queued" })
    .toBeGreaterThan(0);
  // The fake transcriber commits a line every second, and lines under 1.5 s are never scored
  // (too little voice to tell). Each of the first speaker's lines in the recorded chunk is made two
  // seconds long, as a real transcriber's are; each line's voice then names that line (the fake
  // microphone talks for 4 s, then pauses for 1).
  const { data: chunk } = await db.from("meeting_audio_chunks").select("meeting_id, started_at, duration_ms").eq("org_id", org.id).order("created_at", { ascending: false }).limit(1).single();
  const chunkStart = Date.parse(chunk!.started_at as string);
  const { data: firstLine } = await db.from("segments").select("speaker").eq("meeting_id", chunk!.meeting_id).not("wall_start_at", "is", null).order("start_ms").limit(1).single();
  const { data: theirs } = await db
    .from("segments")
    .select("el_session_id, segment_index, run_index, start_ms")
    .eq("meeting_id", chunk!.meeting_id)
    .eq("speaker", firstLine!.speaker)
    .gte("wall_start_at", new Date(chunkStart).toISOString())
    .lt("wall_start_at", new Date(chunkStart + Number(chunk!.duration_ms)).toISOString());
  expect(theirs!.length).toBeGreaterThan(0);
  for (const l of theirs!) {
    const { error } = await db.from("segments").update({ end_ms: Number(l.start_ms) + 2000 }).eq("el_session_id", l.el_session_id).eq("segment_index", l.segment_index).eq("run_index", l.run_index);
    expect(error).toBeNull();
  }
  // A chunk is scored once its lines have had a minute to come in: the voice cron (every minute in
  // production) picks it up then.
  await expect
    .poll(
      async () => {
        const cron = await request.get(`${APP_URL}/api/cron/voice`, { headers: { authorization: `Bearer ${process.env.E2E_CRON_SECRET}` } });
        expect(cron.status()).toBe(200);
        return (await db.from("voice_turns").select("user_id").eq("user_id", me.id)).data?.length ?? 0;
      },
      { timeout: 120_000, intervals: [5000], message: "the line is recognised" },
    )
    .toBeGreaterThan(0);
  await expect(page.getByText("känd röst").first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Rut Röst").first()).toBeVisible();
});
