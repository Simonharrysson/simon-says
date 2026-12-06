// Uploads a finished build (desktop/dist) to the public `desktop` bucket (migration 0103), where
// the app's updater (electron-updater, generic provider) and the download link read it.
// The key is SUPABASE_SECRET_KEY from ~/simon-says-private/.env; it is never printed.
// Refuses unless every built app passes codesign, Gatekeeper (spctl) and has its notarisation
// ticket stapled (app and dmg). A version's files are never overwritten: only latest-mac.yml is
// replaced, and it goes last, so an app never sees a version whose files aren't there yet.
//   node scripts/publish.mjs            (uploads)
//   node scripts/publish.mjs --dry-run  (lists what it would upload)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const SUPABASE_URL = "https://orvdeynkpfcujocrjgud.supabase.co";
const BUCKET = "desktop";
const DIST = new URL("../dist/", import.meta.url).pathname;
const dryRun = process.argv.includes("--dry-run");

function secretKey() {
  const file = join(homedir(), "simon-says-private", ".env");
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*SUPABASE_SECRET_KEY\s*=\s*"?([^"\s]+)"?\s*$/.exec(line);
    if (m) return m[1];
  }
  throw new Error(`SUPABASE_SECRET_KEY missing in ${file}`);
}

const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const all = readdirSync(DIST).filter((f) => statSync(join(DIST, f)).isFile());
const files = all.filter((f) => f.includes(version) && /\.(dmg|zip|blockmap)$/.test(f));
if (!files.some((f) => f.endsWith(".zip")) || !all.includes("latest-mac.yml")) {
  console.error(`publish: no build of ${version} in dist/ (need the .zip files and latest-mac.yml). Run npm run dist first.`);
  process.exit(1);
}
files.push("latest-mac.yml");

// The built apps (dist/mac-arm64, dist/mac, dist/mac-universal) and dmgs must be signed and notarised.
function check(what, cmd, args) {
  try {
    execFileSync(cmd, args, { stdio: "pipe", timeout: 300_000 });
  } catch (err) {
    const out = `${err.stdout ?? ""}${err.stderr ?? ""}`.trim().split("\n").slice(-2).join(" ");
    console.error(`publish: refused: ${what} failed (${out.slice(0, 200)})`);
    process.exit(1);
  }
}
const apps = ["mac-arm64", "mac", "mac-universal"]
  .map((d) => join(DIST, d))
  .filter((d) => existsSync(d))
  .flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".app")).map((f) => join(d, f)));
if (apps.length === 0) {
  console.error("publish: refused: no built app in dist/ to check");
  process.exit(1);
}
for (const app of apps) {
  check(`codesign --verify --deep --strict ${basename(app)}`, "codesign", ["--verify", "--deep", "--strict", app]);
  check(`spctl -a -t exec ${basename(app)}`, "spctl", ["-a", "-t", "exec", app]);
  check(`stapler validate ${basename(app)}`, "xcrun", ["stapler", "validate", app]);
}
for (const dmg of files.filter((f) => f.endsWith(".dmg"))) check(`stapler validate ${dmg}`, "xcrun", ["stapler", "validate", join(DIST, dmg)]);

const contentType = (f) => (f.endsWith(".yml") ? "text/yaml" : f.endsWith(".dmg") ? "application/x-apple-diskimage" : f.endsWith(".zip") ? "application/zip" : "application/octet-stream");

if (dryRun) {
  for (const f of files) console.log(`would upload ${f} (${(statSync(join(DIST, f)).size / 1e6).toFixed(1)} MB)`);
  process.exit(0);
}

const key = secretKey();
for (const f of files) {
  const body = readFileSync(join(DIST, f));
  const res = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${encodeURIComponent(basename(f))}`, {
    method: "POST",
    headers: {
      apikey: key,
      authorization: `Bearer ${key}`,
      "content-type": contentType(f),
      // Versioned files are never replaced (a second upload of the same version fails); only the feed is.
      "x-upsert": f === "latest-mac.yml" ? "true" : "false",
      // The feed file must be fresh; the versioned files never change.
      "cache-control": f === "latest-mac.yml" ? "max-age=60" : "max-age=31536000",
    },
    body,
  });
  if (!res.ok) {
    const text = (await res.text()).slice(0, 200);
    if (/Duplicate|already exists/i.test(text)) console.error(`publish: refused: ${f} is already published. Bump the version in package.json.`);
    else console.error(`publish: ${f}: HTTP ${res.status} ${text}`);
    process.exit(1);
  }
  console.log(`uploaded ${f} (${(body.length / 1e6).toFixed(1)} MB)`);
}
console.log(`publish: ${version} is live at ${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/latest-mac.yml`);
