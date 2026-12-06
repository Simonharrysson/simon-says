// Draws the menu-bar icon (a microphone) as macOS template PNGs: black on transparent, 16 pt at
// @1x and @2x. No dependencies: a tiny PNG encoder with 4×4 supersampling. Run once:
//   node scripts/make-tray-icon.mjs
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};

// Shapes in a 16×16 unit box: inside(x, y) → boolean.
const capsule = (x, y) => {
  // Mic head: a rounded rectangle x 5.5–10.5, y 1.5–10 (radius 2.5).
  const cx = Math.min(Math.max(x, 8), 8);
  const cy = Math.min(Math.max(y, 4), 7.5);
  return Math.hypot(x - cx, y - cy) <= 2.5;
};
const arc = (x, y) => {
  // The holder: a U of radius 4.6 around (8, 7.5), 1.2 thick, lower half only.
  const d = Math.hypot(x - 8, y - 7.5);
  return y >= 7.5 && d >= 4.0 && d <= 5.2;
};
const stem = (x, y) => x >= 7.4 && x <= 8.6 && y >= 12.6 && y <= 14.5;
const base = (x, y) => x >= 5.5 && x <= 10.5 && y >= 13.9 && y <= 15.1;
const inside = (x, y) => capsule(x, y) || arc(x, y) || stem(x, y) || base(x, y);

function png(size) {
  const ss = 4;
  const rows = [];
  for (let py = 0; py < size; py++) {
    const row = Buffer.alloc(1 + size * 4);
    for (let px = 0; px < size; px++) {
      let hits = 0;
      for (let sy = 0; sy < ss; sy++)
        for (let sx = 0; sx < ss; sx++) if (inside(((px + (sx + 0.5) / ss) * 16) / size, ((py + (sy + 0.5) / ss) * 16) / size)) hits++;
      row[1 + px * 4 + 3] = Math.round((255 * hits) / (ss * ss));
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

const dir = new URL("../resources/", import.meta.url);
writeFileSync(new URL("trayTemplate.png", dir), png(16));
writeFileSync(new URL("trayTemplate@2x.png", dir), png(32));
console.log("resources/trayTemplate.png, resources/trayTemplate@2x.png");
