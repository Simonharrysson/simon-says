// CI's e2e shards by duration (docs/testing.md "Keeping it stable"). Playwright's own --shard
// cuts the alphabetical test list into equal counts, which put most of the long flows in shard 1.
// This assigns whole spec files, longest first, to the shard with the least time so far, from
// e2e/durations.json (seconds of test time per file, both projects, from a CI run). A file not
// listed counts as 60 s, so a new spec always runs somewhere.
//
//   npx playwright test $(node e2e/shard.mjs 2 5)
import { readdirSync, readFileSync } from "node:fs";

const [index, total] = process.argv.slice(2).map(Number);
if (!(total >= 1 && index >= 1 && index <= total)) throw new Error("usage: node e2e/shard.mjs <index> <total>");
const durations = JSON.parse(readFileSync(new URL("./durations.json", import.meta.url), "utf8"));
const files = readdirSync(new URL("./specs", import.meta.url)).filter((f) => f.endsWith(".spec.ts")).sort();
const byTime = files.map((f) => [f, durations[f] ?? 60]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
const shards = Array.from({ length: total }, () => ({ time: 0, files: [] }));
for (const [file, time] of byTime) {
  const lightest = shards.reduce((a, b) => (b.time < a.time ? b : a));
  lightest.files.push(file);
  lightest.time += time;
}
const mine = shards[index - 1];
// An empty list would make Playwright run the whole suite.
if (mine.files.length === 0) throw new Error(`shard ${index}/${total} has no spec files`);
console.error(`e2e shard ${index}/${total}: ~${mine.time} s of test time in ${mine.files.length} files`);
console.log(mine.files.map((f) => `e2e/specs/${f}`).join(" "));
