// Builds the Mac app (dmg + zip). Signing: CSC_NAME from the environment (the "Developer ID
// Application: …" certificate in the login keychain). Notarisation: when the notarytool keychain
// profile `simonsays-notary` exists, it is used; otherwise the build is signed but not notarised.
// No credentials live in the repo. Usage: CSC_NAME="…" node scripts/dist.mjs [--arm64|--x64]
//
// electron-builder notarises and staples only the .app. When notarising, this script then submits
// each dmg named in latest-mac.yml to Apple, staples it, and rewrites that dmg's sha512/size in latest-mac.yml and its
// blockmap (stapling changes the file), so `npm run upload` can check the dmg is stapled.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";

const FEED_FILE = "latest-mac.yml";

/** latest-mac.yml text with the `files[]` entry for `url` given a new sha512 and size. Only that entry changes. */
export function updateFeedEntry(text, url, { sha512, size }) {
  const feed = yaml.load(text);
  const entry = Array.isArray(feed?.files) ? feed.files.find((f) => f.url === url) : undefined;
  if (!entry) throw new Error(`${FEED_FILE} has no entry for ${url}`);
  entry.sha512 = sha512;
  entry.size = size;
  if (feed.path === url) {
    feed.sha512 = sha512;
  }
  return yaml.dump(feed, { lineWidth: -1 });
}

/** The dmgs latest-mac.yml names: only these are notarised (never a stale or other-arch dmg left in dist/). */
export function dmgsInFeed(text) {
  const feed = yaml.load(text);
  return (Array.isArray(feed?.files) ? feed.files : []).map((f) => f.url).filter((u) => typeof u === "string" && u.endsWith(".dmg"));
}

const defaultExec = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });

function defaultBuildBlockMap(...args) {
  const require = createRequire(import.meta.url);
  return require("app-builder-lib/out/targets/blockmap/blockmap.js").buildBlockMap(...args);
}

/**
 * For each dmg in latest-mac.yml: submit it to Apple (must come back Accepted), staple and validate
 * it, then (stapling changed the file) rebuild its blockmap and its sha512/size in latest-mac.yml.
 * The shell and blockmap builder are passed in, so tests can fake them.
 */
export async function notarizeAndStapleDmgs({ dist, profile, keychain, exec = defaultExec, buildBlockMap = defaultBuildBlockMap, log = console.log }) {
  const feedPath = join(dist, FEED_FILE);
  for (const dmg of dmgsInFeed(readFileSync(feedPath, "utf8"))) {
    const file = join(dist, dmg);
    log(`dist: notarising ${dmg} (this can take minutes)…`);
    const result = JSON.parse(exec("xcrun", ["notarytool", "submit", file, "--keychain-profile", profile, "--keychain", keychain, "--wait", "--output-format", "json"]));
    if (result.status !== "Accepted") {
      throw new Error(`notarisation of ${dmg} ended with status ${result.status} (id ${result.id}); see: xcrun notarytool log ${result.id} --keychain-profile ${profile}`);
    }
    exec("xcrun", ["stapler", "staple", file]);
    exec("xcrun", ["stapler", "validate", file]);
    const info = await buildBlockMap(file, "gzip", `${file}.blockmap`);
    writeFileSync(feedPath, updateFeedEntry(readFileSync(feedPath, "utf8"), dmg, info));
    log(`dist: ${dmg} notarised and stapled (${info.size} bytes).`);
  }
}

async function main() {
  const PROFILE = process.env.APPLE_KEYCHAIN_PROFILE || "simonsays-notary";
  const KEYCHAIN = process.env.APPLE_KEYCHAIN || join(homedir(), "Library/Keychains/login.keychain-db");

  const hasProfile = () => {
    try {
      execFileSync("xcrun", ["notarytool", "history", "--keychain-profile", PROFILE, "--keychain", KEYCHAIN], { stdio: "ignore", timeout: 60_000 });
      return true;
    } catch {
      return false;
    }
  };

  const env = { ...process.env };
  if (process.env.CSC_IDENTITY_AUTO_DISCOVERY !== "false" && !env.CSC_NAME) console.warn("dist: CSC_NAME is not set; electron-builder looks for a certificate itself.");
  const notarise = env.CSC_IDENTITY_AUTO_DISCOVERY !== "false" && hasProfile();
  if (notarise) {
    env.APPLE_KEYCHAIN = KEYCHAIN;
    env.APPLE_KEYCHAIN_PROFILE = PROFILE;
    console.log(`dist: notarising with the keychain profile "${PROFILE}".`);
  } else {
    delete env.APPLE_KEYCHAIN_PROFILE;
    console.warn(`dist: no notarytool profile "${PROFILE}": the build is not notarised.`);
  }

  const args = ["electron-builder", "--mac", ...process.argv.slice(2), "--publish", "never"];
  const run = spawnSync("npx", args, { stdio: "inherit", env });
  if (run.status !== 0) process.exit(run.status ?? 1);
  if (notarise) await notarizeAndStapleDmgs({ dist: join(fileURLToPath(new URL("..", import.meta.url)), "dist"), profile: PROFILE, keychain: KEYCHAIN });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error(`dist: ${err.message}`);
    process.exit(1);
  });
}
