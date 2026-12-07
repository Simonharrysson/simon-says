// Builds the app icon from resources/icon.svg (the "Simon Says" wordmark) and resources/icon-small.svg
// (its "S", for 32 px and below, where two words can't be read): resources/icon.icns (16–1024 px, @1x and @2x, for
// electron-builder) and resources/icon.png (512 px, the Dock icon when running unpackaged).
// macOS only, no npm dependencies: swift (NSImage renders the SVG) and iconutil. Run after editing
// either SVG, and commit both outputs:
//   npm run icon
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const resources = path.join(here, "..", "resources");
const read = (name) => {
  const svg = readFileSync(path.join(resources, name), "utf8");
  if (!/id="mark"[^>]*stroke-width="0"/.test(svg)) throw new Error(`${name}: the mark (id="mark") needs stroke-width="0"`);
  return svg;
};
const large = read("icon.svg");
const small = read("icon-small.svg");

/** Up to 32 px the two-word wordmark is unreadable, so those sizes use the single "S". */
const SMALL_MAX_PX = 32;

/**
 * At 16 and 32 px the serif's thin strokes fade to grey, so those sizes get a thicker "S" (Apple's
 * advice: simplify small icon sizes). Stroke width is in the glyph's font units.
 */
const strokeFor = (px) => (px <= 16 ? 45 : px <= SMALL_MAX_PX ? 28 : 0);

// iconutil's names: icon_<pt>x<pt>[@2x].png
const entries = [16, 32, 128, 256, 512].flatMap((pt) => [
  { name: `icon_${pt}x${pt}.png`, px: pt },
  { name: `icon_${pt}x${pt}@2x.png`, px: pt * 2 },
]);

const tmp = mkdtempSync(path.join(tmpdir(), "simonsays-icon-"));
try {
  const iconset = path.join(tmp, "icon.iconset");
  mkdirSync(iconset);
  const variants = new Map();
  const variant = (px) => {
    const stroke = strokeFor(px);
    const key = px <= SMALL_MAX_PX ? `small-${stroke}` : "large";
    if (!variants.has(key)) {
      const file = path.join(tmp, `icon-${key}.svg`);
      const svg = px <= SMALL_MAX_PX ? small : large;
      writeFileSync(file, svg.replace(/(id="mark"[^>]*stroke-width=")0"/, `$1${stroke}"`));
      variants.set(key, file);
    }
    return variants.get(key);
  };
  const jobs = entries.flatMap((e) => [variant(e.px), String(e.px), path.join(iconset, e.name)]);
  execFileSync("swift", [path.join(here, "render-svg.swift"), ...jobs], { stdio: "inherit" });
  execFileSync("iconutil", ["-c", "icns", iconset, "-o", path.join(resources, "icon.icns")], { stdio: "inherit" });
  copyFileSync(path.join(iconset, "icon_256x256@2x.png"), path.join(resources, "icon.png"));
  console.log("resources/icon.icns, resources/icon.png");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
