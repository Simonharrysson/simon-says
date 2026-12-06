// Uploads a finished build (desktop/dist) to the public Vercel Blob store `simonsays-desktop`,
// under desktop/mac/, where the app's updater (electron-updater, generic provider) and the
// download link read it. (The old Supabase Storage bucket `desktop` capped uploads at 50 MiB.)
// The token is BLOB_READ_WRITE_TOKEN from ~/simon-says-private/.env; it is never printed.
// Refuses unless every built app passes codesign, Gatekeeper (spctl) and has its notarisation
// ticket stapled (app and dmg). A version's files are never overwritten (checked with `head`
// before anything is uploaded, and `allowOverwrite: false` on the upload itself): only
// latest-mac.yml is replaced, and it goes last, so an app never sees a version whose files
// aren't there yet.
//   node scripts/publish.mjs            (uploads)
//   node scripts/publish.mjs --dry-run  (lists what it would upload)
import { execFileSync } from "node:child_process";
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The store's public base URL (store_UBWYgyHhZx7eKxo8, region arn1). */
export const BLOB_BASE = "https://ubwygyhhzx7ekxo8.public.blob.vercel-storage.com";
/** Where the Mac update files live in the store. Must match UPDATE_FEED_URL in src/config.ts. */
export const PREFIX = "desktop/mac/";
export const FEED_URL = `${BLOB_BASE}/${PREFIX}`;
export const FEED_FILE = "latest-mac.yml";
/** The feed must be fresh; the versioned files never change. */
export const FEED_MAX_AGE = 60;
export const VERSIONED_MAX_AGE = 31536000;

export function readToken(file = join(homedir(), "simon-says-private", ".env")) {
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*(?:export\s+)?BLOB_READ_WRITE_TOKEN\s*=\s*["']?([^"'\s]+)["']?\s*$/.exec(line);
    if (m) return m[1];
  }
  throw new Error(`BLOB_READ_WRITE_TOKEN missing in ${file}`);
}

export const contentType = (f) =>
  f.endsWith(".yml") ? "text/yaml" : f.endsWith(".dmg") ? "application/x-apple-diskimage" : f.endsWith(".zip") ? "application/zip" : "application/octet-stream";

class Refused extends Error {}

/**
 * Checks and uploads one build. Returns 0 on success, 1 when refused or failed.
 * Everything outside (the shell, the Blob API, the token, the output) is passed in, so tests can fake it.
 */
export async function publish({ dist, version, dryRun = false, exec, blob, token, log = console.log, error = console.error }) {
  try {
    const all = readdirSync(dist).filter((f) => statSync(join(dist, f)).isFile());
    const versioned = all.filter((f) => f.includes(version) && /\.(dmg|zip|blockmap)$/.test(f));
    if (!versioned.some((f) => f.endsWith(".zip")) || !all.includes(FEED_FILE)) {
      throw new Refused(`no build of ${version} in dist/ (need the .zip files and ${FEED_FILE}). Run npm run dist first.`);
    }

    // The built apps (dist/mac-arm64, dist/mac, dist/mac-universal) and dmgs must be signed and notarised.
    const check = (what, cmd, args) => {
      try {
        exec(cmd, args);
      } catch (err) {
        const out = `${err?.stdout ?? ""}${err?.stderr ?? ""}`.trim().split("\n").slice(-2).join(" ");
        throw new Refused(`refused: ${what} failed (${out.slice(0, 200)})`);
      }
    };
    const apps = ["mac-arm64", "mac", "mac-universal"]
      .map((d) => join(dist, d))
      .filter((d) => existsSync(d))
      .flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".app")).map((f) => join(d, f)));
    if (apps.length === 0) throw new Refused("refused: no built app in dist/ to check");
    for (const app of apps) {
      check(`codesign --verify --deep --strict ${basename(app)}`, "codesign", ["--verify", "--deep", "--strict", app]);
      check(`spctl -a -t exec ${basename(app)}`, "spctl", ["-a", "-t", "exec", app]);
      check(`stapler validate ${basename(app)}`, "xcrun", ["stapler", "validate", app]);
    }
    for (const dmg of versioned.filter((f) => f.endsWith(".dmg"))) check(`stapler validate ${dmg}`, "xcrun", ["stapler", "validate", join(dist, dmg)]);

    const files = [...versioned, FEED_FILE];
    if (dryRun) {
      for (const f of files) log(`would upload ${PREFIX}${f} (${(statSync(join(dist, f)).size / 1e6).toFixed(1)} MB)`);
      return 0;
    }

    // A version's files are never replaced: refuse before uploading anything if one is already there.
    for (const f of versioned) {
      let present = true;
      try {
        await blob.head(`${PREFIX}${f}`, { token });
      } catch (err) {
        // Only "not found" means absent; any other error (auth, network) stops the release.
        if (!(err instanceof blob.BlobNotFoundError)) throw err;
        present = false;
      }
      if (present) throw new Refused(`refused: ${f} is already published. Bump the version in package.json.`);
    }

    // Versioned files first, the feed last: an app never sees a version whose files aren't there yet.
    for (const f of files) {
      const feed = f === FEED_FILE;
      const path = join(dist, f);
      const size = statSync(path).size;
      await blob.put(`${PREFIX}${f}`, feed ? readFileSync(path) : createReadStream(path), {
        access: "public",
        token,
        addRandomSuffix: false,
        allowOverwrite: feed,
        contentType: contentType(f),
        cacheControlMaxAge: feed ? FEED_MAX_AGE : VERSIONED_MAX_AGE,
        multipart: !feed,
      });
      log(`uploaded ${PREFIX}${f} (${(size / 1e6).toFixed(1)} MB)`);
    }
    log(`publish: ${version} is live at ${FEED_URL}${FEED_FILE}`);
    return 0;
  } catch (err) {
    if (err instanceof Refused) error(`publish: ${err.message}`);
    // Blob errors carry no token; keep them short anyway.
    else error(`publish: ${String(err?.message ?? err).slice(0, 200)}`);
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dist = fileURLToPath(new URL("../dist/", import.meta.url));
  const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  const dryRun = process.argv.includes("--dry-run");
  const blob = await import("@vercel/blob");
  const code = await publish({
    dist,
    version,
    dryRun,
    exec: (cmd, args) => execFileSync(cmd, args, { stdio: "pipe", timeout: 300_000 }),
    blob,
    token: dryRun ? undefined : readToken(),
  });
  process.exit(code);
}
