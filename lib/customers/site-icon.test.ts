import sharp from "sharp";
import { describe, expect, it } from "vitest";
import type { Address, RawResponse, Transport } from "@/lib/website/fetch";
import { fetchSiteIcon, iconLinks, iconPng, pngFromIco, sameSite, siteOf, sniffIcon } from "./site-icon";

// The customer icon fetch (0086) with a fake resolver and transport: only the customer's own site,
// only public addresses (each redirect hop too), only real raster images, re-encoded. Fictional hosts.

const PUBLIC = "93.184.216.34";

async function png(side: number): Promise<Uint8Array> {
  return new Uint8Array(await sharp({ create: { width: side, height: side, channels: 4, background: { r: 20, g: 120, b: 200, alpha: 1 } } }).png().toBuffer());
}

function ico(entries: { side: number; data: Uint8Array }[]): Uint8Array {
  const head = 6 + entries.length * 16;
  const total = head + entries.reduce((n, e) => n + e.data.length, 0);
  const b = new Uint8Array(total);
  const v = new DataView(b.buffer);
  v.setUint16(2, 1, true);
  v.setUint16(4, entries.length, true);
  let off = head;
  entries.forEach((e, i) => {
    const at = 6 + i * 16;
    b[at] = e.side >= 256 ? 0 : e.side;
    b[at + 1] = e.side >= 256 ? 0 : e.side;
    v.setUint32(at + 8, e.data.length, true);
    v.setUint32(at + 12, off, true);
    b.set(e.data, off);
    off += e.data.length;
  });
  return b;
}

type Reply = { status?: number; type?: string; body?: Uint8Array | string; location?: string };

function net(dns: Record<string, string[]>, pages: Record<string, Reply>) {
  const seen: string[] = [];
  const resolve = async (host: string): Promise<Address[]> => {
    const list = dns[host];
    if (!list) throw new Error("ENOTFOUND");
    return list.map((address) => ({ address, family: 4 }));
  };
  const transport: Transport = async ({ url }) => {
    seen.push(url.href);
    const r = pages[url.href];
    if (!r) return { status: 404, headers: {}, body: (async function* () {})(), close() {} };
    const bytes = typeof r.body === "string" ? new TextEncoder().encode(r.body) : (r.body ?? new Uint8Array());
    const res: RawResponse = {
      status: r.status ?? (r.location ? 302 : 200),
      headers: { "content-type": r.type ?? "image/png", ...(r.location ? { location: r.location } : {}) },
      body: (async function* () {
        yield bytes;
      })(),
      close() {},
    };
    return res;
  };
  return { resolve, transport, seen };
}

describe("sniff and decode", () => {
  it("knows PNG and ICO; never SVG or HTML", async () => {
    expect(sniffIcon(await png(40))).toBe("png");
    expect(sniffIcon(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(sniffIcon(new TextEncoder().encode("<!doctype html>"))).toBeNull();
    expect(await iconPng(new TextEncoder().encode("<svg/>"))).toBeNull();
  });

  it("takes the largest PNG inside an ICO; a BMP-only ICO gives nothing", async () => {
    const big = await png(64);
    const file = ico([
      { side: 16, data: await png(16) },
      { side: 64, data: big },
    ]);
    expect(pngFromIco(file)).toEqual(big);
    expect(pngFromIco(ico([{ side: 32, data: new Uint8Array(40) }]))).toBeNull();
  });

  it("re-encodes to a 128 px PNG; refuses icons under 32 px", async () => {
    const out = await iconPng(await png(180));
    expect(out && (await sharp(out).metadata())).toMatchObject({ width: 128, height: 128, format: "png" });
    expect(await iconPng(await png(16))).toBeNull();
  });

  it("siteOf: the registrable domain; sameSite only within it", () => {
    expect(siteOf("www.shop.kund.example")).toBe("kund.example");
    expect(siteOf("cdn.kund.co.uk")).toBe("kund.co.uk");
    expect(siteOf("10.0.0.1")).toBeNull();
    expect(siteOf("localhost")).toBeNull();
    expect(sameSite("www.kund.example", "kund.example")).toBe(true);
    expect(sameSite("kund.example.evil.example", "kund.example")).toBe(false);
    expect(sameSite("other.co.uk", "kund.co.uk")).toBe(false);
  });

  it("reads <link rel=icon> hrefs on the customer's own site, largest first, no SVG or data:", () => {
    const html = `<head>
      <link rel="icon" href="/small.png" sizes="16x16">
      <link rel="icon" type="image/svg+xml" href="/logo.svg">
      <link rel="apple-touch-icon" href="https://cdn.kund.example/touch.png">
      <link rel="shortcut icon" href="data:image/png;base64,AAAA">
      <link rel="icon" href="/big.png" sizes="192x192">
      <link rel="stylesheet" href="/a.css">`;
    expect(iconLinks(html + '<link rel="icon" href="https://cdn.other.example/x.png" sizes="512x512">', new URL("https://kund.example/")).map((u) => u.href)).toEqual([
      "https://kund.example/big.png",
      "https://cdn.kund.example/touch.png",
      "https://kund.example/small.png",
    ]);
  });
});

describe("fetchSiteIcon", () => {
  it("apple-touch-icon first", async () => {
    const n = net({ "kund.example": [PUBLIC] }, { "https://kund.example/apple-touch-icon.png": { body: await png(180) } });
    const r = await fetchSiteIcon("kund.example", n);
    expect(r).toMatchObject({ ok: true, from: "https://kund.example/apple-touch-icon.png" });
    expect(n.seen).toEqual(["https://kund.example/apple-touch-icon.png"]);
  });

  it("then the page's <link rel=icon>, then /favicon.ico", async () => {
    const page = `<html><head><link rel="icon" href="/i.png" sizes="64x64"></head></html>`;
    const a = net({ "kund.example": [PUBLIC] }, { "https://kund.example/": { type: "text/html", body: page }, "https://kund.example/i.png": { body: await png(64) } });
    expect(await fetchSiteIcon("kund.example", a)).toMatchObject({ ok: true, from: "https://kund.example/i.png" });
    const b = net({ "kund.example": [PUBLIC] }, { "https://kund.example/favicon.ico": { type: "image/x-icon", body: ico([{ side: 48, data: await png(48) }]) } });
    expect(await fetchSiteIcon("kund.example", b)).toMatchObject({ ok: true, from: "https://kund.example/favicon.ico" });
  });

  it("never a private address: not the host, not a redirect hop, not an icon link", async () => {
    const page = `<link rel="icon" href="https://inne.example/i.png" sizes="64x64">`;
    const n = net(
      { "kund.example": [PUBLIC], "intern.example": ["10.0.0.5"], "inne.example": ["169.254.169.254"] },
      {
        "https://kund.example/apple-touch-icon.png": { location: "https://intern.example/a.png" },
        "https://kund.example/": { type: "text/html", body: page },
        "https://intern.example/a.png": { body: await png(64) },
        "https://inne.example/i.png": { body: await png(64) },
      },
    );
    expect(await fetchSiteIcon("kund.example", n)).toEqual({ ok: false, reason: "no_icon" });
    expect(n.seen.some((u) => u.includes("intern.example") || u.includes("inne.example"))).toBe(false);
    const priv = net({ "lan.example": ["192.168.1.2"] }, {});
    expect(await fetchSiteIcon("lan.example", priv)).toEqual({ ok: false, reason: "no_icon" });
    expect(priv.seen).toEqual([]);
  });

  it("never leaves the customer's own site: a redirect or an icon link to another domain stops, even to a public address", async () => {
    const page = `<link rel="icon" href="https://cdn.annan.example/i.png" sizes="64x64">`;
    const n = net(
      { "kund.example": [PUBLIC], "annan.example": [PUBLIC], "cdn.annan.example": [PUBLIC] },
      {
        "https://kund.example/apple-touch-icon.png": { location: "https://annan.example/a.png" },
        "https://kund.example/": { type: "text/html", body: page },
        "https://kund.example/favicon.ico": { location: "https://annan.example/favicon.ico" },
        "https://annan.example/a.png": { body: await png(64) },
        "https://cdn.annan.example/i.png": { body: await png(64) },
        "https://annan.example/favicon.ico": { body: await png(64) },
      },
    );
    expect(await fetchSiteIcon("kund.example", n)).toEqual({ ok: false, reason: "no_icon" });
    expect(n.seen.some((u) => u.includes("annan.example"))).toBe(false);
    // A redirect within the site is fine (apex → www).
    const w = net({ "kund.example": [PUBLIC], "www.kund.example": [PUBLIC] }, { "https://kund.example/apple-touch-icon.png": { location: "https://www.kund.example/apple-touch-icon.png" }, "https://www.kund.example/apple-touch-icon.png": { body: await png(64) } });
    expect(await fetchSiteIcon("kund.example", w)).toMatchObject({ ok: true });
  });

  it("refuses a host that isn't one (a path, a port, an address with credentials)", async () => {
    for (const h of ["kund.example/x", "kund.example:8443", "user@kund.example", "localhost"]) expect(await fetchSiteIcon(h, net({}, {}))).toEqual({ ok: false, reason: "bad_host" });
  });

  it("an SVG answered as an image is never decoded", async () => {
    const n = net({ "kund.example": [PUBLIC] }, { "https://kund.example/apple-touch-icon.png": { body: "<svg xmlns='http://www.w3.org/2000/svg'/>" } });
    expect(await fetchSiteIcon("kund.example", n)).toEqual({ ok: false, reason: "no_icon" });
  });
});
