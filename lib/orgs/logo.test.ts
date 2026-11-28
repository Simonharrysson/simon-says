import { describe, expect, it } from "vitest";
import { fitWithin, logoUrl, sniffImage } from "./logo";

describe("logo helpers", () => {
  it("keeps the whole image: longest side at most 256, aspect kept, never enlarged", () => {
    // A wide wordmark stays wide (it used to be centre-cropped to a square).
    expect(fitWithin(1200, 300)).toEqual({ width: 256, height: 64 });
    expect(fitWithin(300, 600)).toEqual({ width: 128, height: 256 });
    expect(fitWithin(1024, 1024)).toEqual({ width: 256, height: 256 });
    expect(fitWithin(64, 32)).toEqual({ width: 64, height: 32 });
    expect(fitWithin(5000, 1)).toEqual({ width: 256, height: 1 });
    expect(fitWithin(100, 50, 40)).toEqual({ width: 40, height: 20 });
  });

  it("versions the URL and has none without a logo", () => {
    expect(logoUrl("o1", null)).toBeNull();
    const a = logoUrl("o1", "2026-11-26T10:00:00Z");
    const b = logoUrl("o1", "2026-11-26T10:00:01Z");
    expect(a).toMatch(/^\/api\/orgs\/o1\/logo\?v=/);
    expect(a).not.toBe(b);
  });

  it("knows PNG, JPEG and WebP by their bytes, nothing else", () => {
    expect(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]))).toBe("image/png");
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImage(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImage(new TextEncoder().encode("<svg xmlns=…>"))).toBeNull();
    expect(sniffImage(new Uint8Array([]))).toBeNull();
  });
});
