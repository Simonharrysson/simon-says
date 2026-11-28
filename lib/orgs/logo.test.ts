import { describe, expect, it } from "vitest";
import { fitWithin, imageSize, logoTileWidth, logoUrl, sniffImage } from "./logo";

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
  it("reads the pixel size of PNG, WebP (lossy, lossless, extended) and JPEG from the bytes", () => {
    const b64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));
    // Tiny generated images (300×75 WebP, 120×40 JPEG, 256×64 PNG).
    expect(imageSize(b64("UklGRn4AAABXRUJQVlA4IHIAAACQCACdASosAUsAP3G42GU0ryunIGgCkC4JaW7hdgDrR6AB3Q6qk2TEOqpNk3CghqqTZMQ6qk2TEOqpNkxDqqTZMQ6qk7RI6qk2TEN4AAD+/u6uMgYBVTB6vCR2D7Xh5q+CwlJ+XF4oKBFoTqUIEwmoAAA="))).toEqual({ width: 300, height: 75 });
    expect(imageSize(b64("UklGRiQAAABXRUJQVlA4TBcAAAAvK4ESAAdQilLUo/8BAEX6/18i+p+CDAA="))).toEqual({ width: 300, height: 75 });
    expect(imageSize(b64("UklGRpAAAABXRUJQVlA4WAoAAAAQAAAAKwEASgAAQUxQSA8AAAABBxAREQBQpP//JaL/KcgAVlA4IFoAAADQCACdASosAUsAP3G42GU0ryunIGgCkC4JaQAW30Ad0OqpNkxDqqP4ZmREQzKiIZmvWZkREMyoiGZksWVEQzMiIhmVEn0REMyoiGZkREMAAP7uPAAAAAAAAAA="))).toEqual({ width: 300, height: 75 });
    expect(imageSize(b64("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAFA3PEY8MlBGQUZaVVBfeMiCeG5uePWvuZHI////////////////////////////////////////////////////2wBDAVVaWnhpeOuCguv/////////////////////////////////////////////////////////////////////////wAARCAAoAHgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwClRRRQAUUUUAFFFFABRRRQAUUUUAFFFFABRRRQAUUUUAFFFFABRRRQAUUUUAFFFFABRRRQAUUUUAFFFFABRRRQAUUUUAFFFFABRRRQAUUUUAFFFFABRRRQAUUUUAFFFFAH/9k="))).toEqual({ width: 120, height: 40 });
    expect(imageSize(b64("iVBORw0KGgoAAAANSUhEUgAAAQAAAABACAYAAAD1Xam+AAAAV0lEQVR4nO3BMQEAAADCoPVPbQhfoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKDbAABPAAG0Yt63AAAAAElFTkSuQmCC"))).toEqual({ width: 256, height: 64 });
    expect(imageSize(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]))).toBeNull();
    expect(imageSize(new TextEncoder().encode("<svg/>"))).toBeNull();
  });

  it("sizes the tile: square for square or tall logos, wider for wide ones, at most 3:1", () => {
    expect(logoTileWidth(48, 1)).toBe(48);
    expect(logoTileWidth(48, 0.5)).toBe(48);
    expect(logoTileWidth(48, 2)).toBe(96);
    expect(logoTileWidth(48, 4)).toBe(144);
    expect(logoTileWidth(36, 4)).toBe(108);
    expect(logoTileWidth(36, null)).toBe(36);
    expect(logoTileWidth(36, Number.NaN)).toBe(36);
    // List rows cap at 2:1, so a wide logo fills the fixed 72×36 slot.
    expect(logoTileWidth(36, 4, 2)).toBe(72);
    expect(logoTileWidth(36, 1.5, 2)).toBe(54);
  });
});
