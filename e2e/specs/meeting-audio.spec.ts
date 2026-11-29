import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, test } from "../fixtures";

// Meeting audio (0079): the live page records exactly what goes to the transcription (the fake
// mic's tone) and uploads standalone WebM chunks. Pausa ends the chunk and records nothing until
// Fortsätt; Avsluta uploads the last chunk; Radera mötet removes them all. No paid STT: the fake
// ElevenLabs server transcribes the tone.

async function chunks(db: SupabaseClient, meetingId: string): Promise<{ seq: number; duration_ms: number }[]> {
  const { data } = await db.from("meeting_audio_chunks").select("seq, duration_ms").eq("meeting_id", meetingId).not("uploaded_at", "is", null).order("seq");
  return (data ?? []) as { seq: number; duration_ms: number }[];
}

async function objectNames(db: SupabaseClient, orgId: string, meetingId: string): Promise<string[]> {
  const { data } = await db.storage.from("meeting-audio").list(`${orgId}/${meetingId}`);
  return (data ?? []).map((o) => o.name).sort();
}

test("a meeting's audio lands in chunks, Pausa stops them, Radera mötet removes them", async ({ seedOrg, signedIn, newEmail, db }) => {
  test.setTimeout(150_000);
  const email = newEmail("ljud");
  const org = await seedOrg({ admin: email });
  const { page } = await signedIn(email, org.url);

  await page.getByRole("link", { name: "Starta utan förberedelse" }).click();
  const consent = page.getByRole("checkbox", { name: "Alla i rummet vet att mötet transkriberas och kan be om paus" });
  await expect(async () => {
    await consent.check({ timeout: 2000 });
  }).toPass({ timeout: 30_000 });
  await page.getByRole("button", { name: "Starta mötet" }).click();
  await expect(page.getByRole("heading", { name: "Namnrunda" })).toBeVisible({ timeout: 30_000 });
  const meetingId = page.url().split("/").at(-1)!;
  await page.getByRole("button", { name: "Hoppa över" }).click();
  // The quiet line in the info area says it, calmly.
  await expect(page.getByText("Ljudet sparas i 90 dagar för att förbättra tjänsten.")).toBeVisible();

  // A few seconds of the tone, then Pausa: that chunk is cut and uploaded at once.
  await page.waitForTimeout(4000);
  await page.getByRole("button", { name: "Paus", exact: true }).click();
  await expect(page.getByRole("button", { name: "Fortsätt", exact: true })).toBeVisible();
  await expect.poll(async () => (await chunks(db, meetingId)).length, { timeout: 30_000, message: "the first chunk lands" }).toBe(1);
  const [first] = await chunks(db, meetingId);
  expect(first.seq).toBe(0);
  expect(first.duration_ms).toBeGreaterThan(2000);
  expect(first.duration_ms).toBeLessThan(30_000);

  // Paused: nothing is recorded, nothing more arrives.
  await page.waitForTimeout(6000);
  expect(await chunks(db, meetingId)).toHaveLength(1);

  // Fortsätt, a little more, Avsluta: the last chunk uploads with the end.
  await page.getByRole("button", { name: "Fortsätt", exact: true }).click();
  await page.waitForTimeout(3000);
  await page.getByRole("button", { name: "Avsluta", exact: true }).click();
  await page.getByRole("dialog", { name: "Avsluta mötet?" }).getByRole("button", { name: "Avsluta mötet" }).click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${org.id}/mote/${meetingId}$`), { timeout: 60_000 });
  await expect.poll(async () => (await chunks(db, meetingId)).length, { timeout: 30_000, message: "the last chunk lands" }).toBe(2);
  const second = (await chunks(db, meetingId))[1];
  // Only the time after Fortsätt: the pause is not in any file.
  expect(second.duration_ms).toBeLessThan(15_000);
  expect(await objectNames(db, org.id, meetingId)).toEqual(["0.webm", "1.webm"]);
  // Each file is a standalone WebM (its own header), so each plays on its own.
  for (const name of ["0.webm", "1.webm"]) {
    const { data } = await db.storage.from("meeting-audio").download(`${org.id}/${meetingId}/${name}`);
    const head = new Uint8Array(await data!.arrayBuffer()).slice(0, 4);
    expect(Array.from(head), name).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
  }
  // The starter can't fetch it back: only the team's dashboard can.
  expect((await page.request.get(`/api/admin/audio/${meetingId}/0`)).status()).toBe(404);

  // Radera mötet: the audio goes with it.
  await expect.poll(async () => (await db.from("meetings").select("status").eq("id", meetingId).single()).data?.status, { timeout: 60_000 }).toBe("done");
  const res = await page.request.delete(`/api/meetings/${meetingId}`);
  expect(res.status()).toBe(200);
  expect(await objectNames(db, org.id, meetingId)).toEqual([]);
  expect(await chunks(db, meetingId)).toHaveLength(0);
});
