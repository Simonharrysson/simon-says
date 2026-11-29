"use client";

import { ICON_SIZE, ORIGINAL_MAX_BYTES, ORIGINAL_MAX_SIDE, contentBox, drawRect, inkStats, suggestBg, type ContentBox, type IconBg, type IconCrop } from "@/lib/orgs/icon";
import { LOGO_MAX_BYTES, LOGO_MAX_INPUT_BYTES, isLogoType } from "@/lib/orgs/logo";

// The browser side of "Redigera ikon": open the picked file, render the square from the crop
// (the same drawing for the live previews and the saved 512 px icon), and keep the original
// small enough to send (the route re-checks and re-encodes both).

export type IconSource = { bitmap: ImageBitmap; width: number; height: number };
export type OpenError = "wrongType" | "tooBigInput" | "cantOpen";

export async function openImage(blob: Blob, checkType = true): Promise<{ ok: true; source: IconSource } | { ok: false; error: OpenError }> {
  if (checkType && !isLogoType(blob.type)) return { ok: false, error: "wrongType" };
  if (blob.size > LOGO_MAX_INPUT_BYTES) return { ok: false, error: "tooBigInput" };
  try {
    const bitmap = await createImageBitmap(blob);
    return { ok: true, source: { bitmap, width: bitmap.width, height: bitmap.height } };
  } catch {
    return { ok: false, error: "cantOpen" };
  }
}

/** Draws the icon into a `size`-px square on `ctx`: the background, then the image where the crop puts it. */
export function drawIcon(ctx: CanvasRenderingContext2D, src: IconSource, crop: IconCrop, bg: IconBg, size: number) {
  ctx.clearRect(0, 0, size, size);
  if (bg !== "transparent") {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, size, size);
  }
  const r = drawRect(crop, src.width, src.height, size);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src.bitmap, r.x, r.y, r.width, r.height);
}

const encode = (canvas: HTMLCanvasElement, type: string, quality?: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

/** The 512×512 icon as WebP (PNG where WebP can't be encoded), or null. */
export async function exportIcon(src: IconSource, crop: IconCrop, bg: IconBg): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = ICON_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  drawIcon(ctx, src, crop, bg, ICON_SIZE);
  let blob = await encode(canvas, "image/webp", 0.92);
  if (!blob || blob.type !== "image/webp") blob = await encode(canvas, "image/png");
  return blob && blob.size <= LOGO_MAX_BYTES ? blob : null;
}

/**
 * The original to keep: the file itself when it is small enough, else redrawn with its longest
 * side at most 2048 px (then 1536, 1024) in its own format (WebP for PNG, so transparency stays
 * and it fits). Null when nothing fits in 3 MB.
 */
export async function prepareOriginal(file: Blob, src: IconSource): Promise<Blob | null> {
  if (isLogoType(file.type) && file.size <= ORIGINAL_MAX_BYTES && Math.max(src.width, src.height) <= ORIGINAL_MAX_SIDE) return file;
  for (const side of [ORIGINAL_MAX_SIDE, 1536, 1024]) {
    const scale = Math.min(1, side / Math.max(src.width, src.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(src.width * scale));
    canvas.height = Math.max(1, Math.round(src.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(src.bitmap, 0, 0, canvas.width, canvas.height);
    const type = file.type === "image/jpeg" ? "image/jpeg" : "image/webp";
    let blob = await encode(canvas, type, 0.92);
    if (!blob || blob.type !== type) blob = await encode(canvas, "image/png");
    if (blob && blob.size <= ORIGINAL_MAX_BYTES) return blob;
  }
  return null;
}

function sample(src: IconSource) {
  const n = 64;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = n;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  const s = n / Math.max(src.width, src.height);
  const w = Math.max(1, Math.round(src.width * s));
  const h = Math.max(1, Math.round(src.height * s));
  ctx.drawImage(src.bitmap, 0, 0, w, h);
  return { data: ctx.getImageData(0, 0, w, h).data, w, h };
}

/** The artwork's transparency and average ink, from a 64 px sample (for the contrast hints). */
export function sampleInk(src: IconSource): { transparent: boolean; ink: number | null } {
  const px = sample(src);
  return px ? inkStats(px.data) : { transparent: false, ink: null };
}

/** The artwork's box without its margin (the first crop fills the square with it). */
export function sampleBox(src: IconSource): ContentBox | null {
  const px = sample(src);
  return px ? contentBox(px.data, px.w, px.h) : null;
}

/** The background a new upload starts with (`suggestBg`: white behind dark artwork on transparency, …). */
export function sampleBg(src: IconSource): IconBg {
  const px = sample(src);
  return px ? suggestBg(px.data, px.w, px.h) : "transparent";
}
