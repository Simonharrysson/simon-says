import { randomUUID } from "node:crypto";
import { expect, expectAccessible, seedMeeting, test } from "../fixtures";

// Talare across a Pausa (2026-12-01): every new ElevenLabs session (Pausa, a reconnect, the hourly
// rollover) restarts its own labels at speaker_0. The live page keeps ONE speaker list for the
// whole meeting: earlier names stay, a later session's new voices are numbered after the earlier
// ones (never a second "Talare 1"), and naming a later voice as someone named before makes them
// one entry. Fictional data; the fake ElevenLabs transcribes the new session.

const must = <T>(what: string, r: { data: T; error: { message: string } | null }): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

test("after a new session the speaker list carries on: names kept, numbers continue, same person merges @phone", async ({ page, db, seedOrg }) => {
  test.setTimeout(90_000);
  const org = await seedOrg({ people: ["Anna Berg"] });
  const m = await seedMeeting(db, org, { status: "live", daysAgo: 0 });
  // Session 1 (before the pause): Anna, named on the live page, and one voice nobody named.
  const s1 = `el-${randomUUID()}`;
  const started = new Date(Date.now() - 10 * 60_000).toISOString();
  // Last heard from 2 minutes ago: not "connected elsewhere" (no Ta över här), and still within the
  // grace period, so another spec's finalize cron never ends it.
  must("meeting", await db.from("meetings").update({ started_at: started, last_heartbeat_at: new Date(Date.now() - 2 * 60_000).toISOString() }).eq("id", m.id));
  must("session", await db.from("el_sessions").insert({ id: s1, meeting_id: m.id, max_seconds: 3600, kind: "test", started_at: started, closed_at: new Date(Date.now() - 5 * 60_000).toISOString(), name_round_at: started }));
  const anna = must("person", await db.from("people").select("id").eq("org_id", org.id).eq("name", "Anna Berg").single()) as { id: string };
  must("speakers", await db.from("speaker_map").insert({ meeting_id: m.id, el_session_id: s1, speaker_label: "speaker_0", display_name: "Anna Berg", person_id: anna.id, named_by: "human" }));
  must(
    "segments",
    await db.from("segments").insert(
      [
        ["speaker_0", "Välkomna, vi börjar med budgeten."],
        ["speaker_1", "Jag har siffrorna för hösten här."],
        ["speaker_0", "Bra, då tar vi dem efter pausen."],
      ].map(([speaker, text], i) => ({ meeting_id: m.id, el_session_id: s1, segment_index: i, run_index: 0, speaker, text, start_ms: 1000 + i * 20_000, end_ms: 15_000 + i * 20_000, tick_no: 1 })),
    ),
  );

  await page.goto(`/meetings/${m.id}`);
  await page.getByRole("button", { name: "Fortsätt mötet" }).click();
  const list = page.getByRole("region", { name: "Talare", exact: true });
  // The new session's voices arrive; show every voice (only the top three show at first).
  const all = list.getByRole("button", { name: /^Visa alla/ });
  await expect(all).toBeVisible({ timeout: 45_000 });
  await all.click();
  // The new session's first voice (whichever label the fake gives it) is "Talare 3", after the two
  // voices heard before the pause, never a second "Talare 1".
  const field = list.getByRole("combobox", { name: "Namn för Talare 3", exact: true });
  await expect(field).toBeVisible({ timeout: 30_000 });
  await expect(list.getByRole("combobox", { name: "Namn för Talare 1", exact: true })).toHaveCount(0);
  await expect(list).not.toContainText(/del \d/);
  // Anna's name carried over from before the pause.
  await expect(list.getByRole("listitem").filter({ hasText: "Anna Berg" })).toHaveCount(1);
  await expectAccessible(page);

  // That voice is Anna again: one entry for the whole meeting, not two.
  await field.fill("Anna Berg");
  await field.press("Enter");
  await expect(list.getByRole("combobox", { name: "Namn för Talare 3", exact: true })).toHaveCount(0, { timeout: 15_000 });
  await expect(list.getByRole("listitem").filter({ hasText: "Anna Berg" })).toHaveCount(1);
  // Both sessions' labels carry her name now.
  await expect
    .poll(async () => (await db.from("speaker_map").select("el_session_id").eq("meeting_id", m.id).eq("display_name", "Anna Berg")).data?.length ?? 0)
    .toBe(2);
});
