// Builds the Mac app (dmg + zip). Signing: CSC_NAME from the environment (the "Developer ID
// Application: …" certificate in the login keychain). Notarisation: when the notarytool keychain
// profile `simonsays-notary` exists, it is used; otherwise the build is signed but not notarised.
// No credentials live in the repo. Usage: CSC_NAME="…" node scripts/dist.mjs [--arm64|--x64]
import { execFileSync, spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const PROFILE = process.env.APPLE_KEYCHAIN_PROFILE || "simonsays-notary";
const KEYCHAIN = process.env.APPLE_KEYCHAIN || join(homedir(), "Library/Keychains/login.keychain-db");

function hasProfile() {
  try {
    execFileSync("xcrun", ["notarytool", "history", "--keychain-profile", PROFILE, "--keychain", KEYCHAIN], { stdio: "ignore", timeout: 60_000 });
    return true;
  } catch {
    return false;
  }
}

const env = { ...process.env };
if (process.env.CSC_IDENTITY_AUTO_DISCOVERY !== "false" && !env.CSC_NAME) console.warn("dist: CSC_NAME is not set; electron-builder looks for a certificate itself.");
if (env.CSC_IDENTITY_AUTO_DISCOVERY !== "false" && hasProfile()) {
  env.APPLE_KEYCHAIN = KEYCHAIN;
  env.APPLE_KEYCHAIN_PROFILE = PROFILE;
  console.log(`dist: notarising with the keychain profile "${PROFILE}".`);
} else {
  delete env.APPLE_KEYCHAIN_PROFILE;
  console.warn(`dist: no notarytool profile "${PROFILE}": the build is not notarised.`);
}

const args = ["electron-builder", "--mac", ...process.argv.slice(2), "--publish", "never"];
const run = spawnSync("npx", args, { stdio: "inherit", env });
process.exit(run.status ?? 1);
