"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { IconMinus, IconPlus } from "@/components/ui/icons";
import { Slider } from "@/components/ui/slider";
import {
  BG_BLACK,
  BG_WHITE,
  SLIDER_STEPS,
  clampCrop,
  contrastHint,
  defaultCrop,
  drawRect,
  normalizeHex,
  panBy,
  sliderToZoom,
  zoomAt,
  zoomToSlider,
  type IconBg,
  type IconCrop,
} from "@/lib/orgs/icon";
import { cn } from "@/lib/utils";
import { drawIcon, exportIcon, openImage, prepareOriginal, sampleBg, sampleBox, sampleInk, type IconSource, type OpenError } from "./icon-image";

// "Redigera ikon" (Slack-style, 0076): the picked image in a square crop frame with a rounded
// mask. Drag to pan, pinch / wheel / slider / + − to zoom, arrows to nudge, Återställ. A
// background for transparent artwork, with a gentle contrast hint. Live previews at list (36) and
// header (48) size on the light and the dark surface. Nothing is saved before Spara.

export type IconEditorSource =
  | { kind: "file"; file: File }
  | { kind: "stored"; url: string; /** false: a logo from before 0076 (no original): it becomes the original on save. */ original: boolean; /** The icon, if the original can't be read. */ fallback?: string | null };

export interface IconSaveInput {
  icon: Blob;
  /** The original to keep, or null to keep the one on file. */
  original: Blob | null;
  crop: IconCrop;
  bg: IconBg;
}

export interface IconEditorProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orgName: string;
  source: IconEditorSource | null;
  /** The last crop and background (re-editing), or null for a new upload. */
  crop: IconCrop | null;
  bg: IconBg | null;
  /** Saves; resolves to an error sentence, or null when saved (the dialog then closes). */
  onSave: (input: IconSaveInput) => Promise<string | null>;
}

/** The surfaces the previews sit on (globals.css --board, light and dark). */
const PREVIEW = {
  light: { bg: "#fafafa", ink: "#171717" },
  dark: { bg: "#000000", ink: "#ededed" },
} as const;
/** The margin around the crop square inside the stage, as a share of the stage. */
const MARGIN = 0.1;
/** Corner radius of the icon (OrgIcon): ~22% of its side. */
const RADIUS = 0.22;
const NUDGE = 4;
const NUDGE_FAST = 24;
const ZOOM_STEP = 1.1;

type Loaded = { state: "loading" } | { state: "error"; error: OpenError | "fetch" } | { state: "ready"; src: IconSource; blob: Blob };

export function IconEditor(p: IconEditorProps) {
  const t = useTranslations("onboarding.logo.editor");
  return (
    <Dialog open={p.open} onOpenChange={p.onOpenChange}>
      <DialogContent
        className={cn(
          "w-[min(34rem,calc(100vw-2rem))]",
          // A bottom sheet on a phone: full width, from the bottom edge, sliding up.
          "max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:w-full max-sm:max-h-[92dvh] max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-t-xl max-sm:rounded-b-none max-sm:data-[state=open]:zoom-in-100 max-sm:data-[state=open]:slide-in-from-bottom-8",
        )}
        data-icon-editor
      >
        {p.open && p.source ? <EditorBody {...p} source={p.source} key={sourceKey(p.source)} /> : <DialogTitle className="sr-only">{t("title")}</DialogTitle>}
      </DialogContent>
    </Dialog>
  );
}

const sourceKey = (s: IconEditorSource) => (s.kind === "file" ? `f:${s.file.name}:${s.file.size}:${s.file.lastModified}` : `s:${s.url}`);

function EditorBody(p: IconEditorProps & { source: IconEditorSource }) {
  const t = useTranslations("onboarding.logo.editor");
  const lt = useTranslations("onboarding.logo");
  const id = useId();
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [crop, setCrop] = useState<IconCrop | null>(null);
  const [bg, setBg] = useState<IconBg>(p.bg ?? "transparent");
  const [custom, setCustom] = useState<string>(() => (p.bg && p.bg !== "transparent" && p.bg !== BG_WHITE && p.bg !== BG_BLACK ? p.bg : "#2b59c3"));
  const [hexText, setHexText] = useState<string>(custom);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const usedFallback = useRef(false);
  const [first, setFirst] = useState<IconCrop | null>(null);

  // Open the image: the picked file, or the stored original (or a pre-0076 logo).
  const { source } = p;
  useEffect(() => {
    let live = true;
    let opened: ImageBitmap | null = null;
    (async () => {
      let blob: Blob;
      if (source.kind === "file") blob = source.file;
      else {
        let res = await fetch(source.url).catch(() => null);
        // The original went missing: fall back to the icon itself (it then becomes the original).
        if (!res?.ok && source.fallback) {
          res = await fetch(source.fallback).catch(() => null);
          usedFallback.current = Boolean(res?.ok);
        }
        if (!res?.ok) return live && setLoaded({ state: "error", error: "fetch" });
        blob = await res.blob();
      }
      const r = await openImage(blob, source.kind === "file");
      if (!live) return r.ok && r.source.bitmap.close();
      if (!r.ok) return setLoaded({ state: "error", error: r.error });
      opened = r.source.bitmap;
      setLoaded({ state: "ready", src: r.source, blob });
      // A new upload starts on a background that makes it readable in light and dark.
      if (!p.bg) {
        const start = sampleBg(r.source);
        setBg(start);
        if (start !== "transparent" && start !== BG_WHITE && start !== BG_BLACK) {
          setCustom(start);
          setHexText(start);
        }
      }
      // The first framing, like Slack: the artwork fills the square (zoom out for more).
      const first = defaultCrop(r.source.width, r.source.height, sampleBox(r.source));
      setFirst(first);
      setCrop(clampCrop(p.crop ?? first, r.source.width, r.source.height));
    })();
    return () => {
      live = false;
      opened?.close();
    };
    // The source is the key of this body; the initial crop is read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const src = loaded.state === "ready" ? loaded.src : null;
  const ink = useInk(src);
  const hint = ink ? contrastHint(ink, bg) : null;

  const save = async () => {
    if (!src || !crop) return;
    setSaving(true);
    setError(null);
    const icon = await exportIcon(src, crop, bg);
    if (!icon) {
      setError(t("cantRender"));
      setSaving(false);
      return;
    }
    let original: Blob | null = null;
    if (source.kind === "file" || !source.original || usedFallback.current) {
      original = await prepareOriginal(loaded.state === "ready" ? loaded.blob : new Blob(), src);
      if (!original) {
        setError(t("originalTooBig"));
        setSaving(false);
        return;
      }
    }
    const message = await p.onSave({ icon, original, crop, bg });
    setSaving(false);
    if (message) setError(message);
    else p.onOpenChange(false);
  };

  const pickBg = (v: IconBg) => {
    setBg(v);
  };
  const chips: { value: "transparent" | "white" | "black" | "custom"; label: string; bg: IconBg }[] = [
    { value: "transparent", label: t("bgTransparent"), bg: "transparent" },
    { value: "white", label: t("bgWhite"), bg: BG_WHITE },
    { value: "black", label: t("bgBlack"), bg: BG_BLACK },
    { value: "custom", label: t("bgCustom"), bg: custom as IconBg },
  ];
  const chosen = bg === "transparent" ? "transparent" : bg === BG_WHITE ? "white" : bg === BG_BLACK ? "black" : "custom";
  const hexValid = normalizeHex(hexText) !== null;

  return (
    <>
      <DialogBody className="gap-5 max-sm:px-4">
        <div className="flex flex-col gap-1">
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription id={`${id}-lead`}>{t("lead")}</DialogDescription>
        </div>

        <Stage src={src} crop={crop} bg={bg} onCrop={setCrop} loaded={loaded} describedBy={`${id}-keys`} label={t("frame")} />
        <p id={`${id}-keys`} className="sr-only">
          {t("keys")}
        </p>

        <div className="flex items-center gap-2">
          <Button variant="ghost" iconOnly size="sm" icon={<IconMinus size={16} />} disabled={!src || !crop} onClick={() => src && crop && setCrop(zoomAt(crop, crop.zoom / ZOOM_STEP, src.width, src.height))}>
            {t("zoomOut")}
          </Button>
          <Slider
            aria-label={t("zoom")}
            aria-valuetext={crop ? `${Math.round(crop.zoom * 100)} %` : undefined}
            min={0}
            max={SLIDER_STEPS}
            step={1}
            disabled={!src || !crop}
            value={[src && crop ? zoomToSlider(crop.zoom, src.width, src.height) : 0]}
            onValueChange={([v]) => src && crop && setCrop(zoomAt(crop, sliderToZoom(v, src.width, src.height), src.width, src.height))}
            className="flex-1"
          />
          <Button variant="ghost" iconOnly size="sm" icon={<IconPlus size={16} />} disabled={!src || !crop} onClick={() => src && crop && setCrop(zoomAt(crop, crop.zoom * ZOOM_STEP, src.width, src.height))}>
            {t("zoomIn")}
          </Button>
          <Button variant="ghost" size="sm" disabled={!src} onClick={() => first && setCrop(first)}>
            {t("reset")}
          </Button>
        </div>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">{t("bg")}</legend>
          {/* Tinted chips, no borders (never a box in the dialog). */}
          <div className="flex flex-wrap gap-2" data-bg={bg}>
            {chips.map((c) => (
              <label
                key={c.value}
                className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full bg-sunk px-3.5 text-sm font-medium text-ink-2 transition-[background-color,color,transform] duration-150 ease-out hover:text-ink has-[:checked]:bg-ink has-[:checked]:text-on-ink has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus active:scale-[0.97] motion-reduce:transition-none"
              >
                <input type="radio" name={`${id}-bg`} value={c.value} checked={chosen === c.value} onChange={() => pickBg(c.bg)} className="sr-only" />
                <Swatch bg={c.bg} />
                {c.label}
              </label>
            ))}
          </div>
          {chosen === "custom" && (
            <div className="flex flex-wrap items-center gap-2 pt-1 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-1">
              <input
                type="color"
                aria-label={t("bgCustom")}
                value={custom}
                onChange={(e) => {
                  setCustom(e.target.value);
                  setHexText(e.target.value);
                  pickBg(e.target.value as IconBg);
                }}
                className="size-10 cursor-pointer rounded-md bg-transparent p-0 [&::-moz-color-swatch]:rounded-md [&::-moz-color-swatch]:border-0 [&::-webkit-color-swatch]:rounded-md [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0"
              />
              <label className="flex items-center gap-2 text-sm">
                <span className="text-ink-2">{t("customHex")}</span>
                <input
                  type="text"
                  inputMode="text"
                  spellCheck={false}
                  autoComplete="off"
                  maxLength={7}
                  value={hexText}
                  aria-invalid={!hexValid}
                  aria-describedby={hexValid ? undefined : `${id}-hex`}
                  onChange={(e) => {
                    setHexText(e.target.value);
                    const hex = normalizeHex(e.target.value);
                    if (hex) {
                      setCustom(hex);
                      pickBg(hex);
                    }
                  }}
                  className="h-10 w-28 rounded-md border border-control bg-surface px-3 font-mono text-sm text-ink outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus aria-[invalid=true]:border-red"
                />
              </label>
              {!hexValid && (
                <span id={`${id}-hex`} className="text-sm text-red">
                  {t("hexInvalid")}
                </span>
              )}
            </div>
          )}
          <p className="min-h-5 text-sm text-ink-3" aria-live="polite" data-contrast-hint={hint?.key ?? ""}>
            {hint && (
              <>
                {t(`hint.${hint.key}`)}{" "}
                <button type="button" className="font-medium text-blue underline underline-offset-[0.2em] focus-visible:outline-2 focus-visible:outline-focus" onClick={() => pickBg(hint.suggest === "white" ? BG_WHITE : BG_BLACK)}>
                  {t(hint.suggest === "white" ? "useWhite" : "useBlack")}
                </button>
              </>
            )}
          </p>
        </fieldset>

        <section aria-labelledby={`${id}-preview`} className="flex flex-col gap-2">
          <h3 id={`${id}-preview`} className="text-sm font-medium">
            {t("preview")}
          </h3>
          <div className="grid grid-cols-2 gap-2 max-[24rem]:grid-cols-1">
            {(["light", "dark"] as const).map((mode) => (
              <div key={mode} className="flex flex-col gap-3 rounded-md px-3 py-3" style={{ background: PREVIEW[mode].bg, color: PREVIEW[mode].ink }} data-preview={mode}>
                <span className="text-2xs font-medium uppercase tracking-wide opacity-70">{t(mode)}</span>
                {([36, 48] as const).map((size) => (
                  <span key={size} className="flex min-w-0 items-center gap-2.5">
                    <PreviewIcon src={src} crop={crop} bg={bg} size={size} />
                    <span className={cn("truncate font-medium", size === 48 ? "text-base" : "text-sm")}>{p.orgName}</span>
                  </span>
                ))}
              </div>
            ))}
          </div>
        </section>
      </DialogBody>
      <DialogFooter className="items-center max-sm:rounded-b-none max-sm:px-4 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <p className="mr-auto min-h-5 text-sm text-red" aria-live="polite">
          {error ?? (loaded.state === "error" ? lt(loaded.error === "fetch" ? "cantOpen" : loaded.error) : null)}
        </p>
        <Button variant="secondary" onClick={() => p.onOpenChange(false)} disabled={saving}>
          {t("cancel")}
        </Button>
        <Button variant="primary" onClick={save} loading={saving} disabled={!src || !crop || (chosen === "custom" && !hexValid)}>
          {t("save")}
        </Button>
      </DialogFooter>
    </>
  );
}

function Swatch({ bg }: { bg: IconBg }) {
  return (
    <span
      aria-hidden="true"
      className="size-4 flex-none rounded-full"
      style={bg === "transparent" ? { background: "repeating-conic-gradient(#bdbdbd 0 25%, #ffffff 0 50%) 0 0 / 8px 8px" } : { background: bg }}
    />
  );
}

/** The artwork's ink, sampled once per image. */
function useInk(src: IconSource | null) {
  const [ink, setInk] = useState<ReturnType<typeof sampleInk> | null>(null);
  useEffect(() => {
    setInk(src ? sampleInk(src) : null);
  }, [src]);
  return ink;
}

/** A canvas drawn at the device's pixel ratio, sized in CSS px. */
function useCanvas(size: number, draw: (ctx: CanvasRenderingContext2D, size: number) => void, deps: unknown[]) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas || size <= 0) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const px = Math.round(size * dpr);
    if (canvas.width !== px) canvas.width = canvas.height = px;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const frame = requestAnimationFrame(() => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw(ctx, size);
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, ...deps]);
  return ref;
}

function PreviewIcon({ src, crop, bg, size }: { src: IconSource | null; crop: IconCrop | null; bg: IconBg; size: 36 | 48 }) {
  const ref = useCanvas(size, (ctx, s) => (src && crop ? drawIcon(ctx, src, crop, bg, s) : ctx.clearRect(0, 0, s, s)), [src, crop, bg]);
  return <canvas ref={ref} aria-hidden="true" data-preview-size={size} className={cn("flex-none", size === 36 ? "rounded-[8px]" : "rounded-[11px]")} style={{ width: size, height: size }} />;
}

/** The crop frame: the whole image on a dark stage, the square cut out with a rounded mask. */
function Stage({
  src,
  crop,
  bg,
  onCrop,
  loaded,
  describedBy,
  label,
}: {
  src: IconSource | null;
  crop: IconCrop | null;
  bg: IconBg;
  onCrop: (c: IconCrop) => void;
  loaded: Loaded;
  describedBy: string;
  label: string;
}) {
  const t = useTranslations("onboarding.logo.editor");
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize(Math.round(e.contentRect.width)));
    ro.observe(el);
    setSize(Math.round(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, []);
  const m = size * MARGIN;
  const frame = size - 2 * m;

  const ref = useCanvas(
    size,
    (ctx, s) => {
      ctx.clearRect(0, 0, s, s);
      ctx.fillStyle = "#161616";
      ctx.fillRect(0, 0, s, s);
      if (!src || !crop) return;
      const f = s - 2 * (s * MARGIN);
      const o = s * MARGIN;
      // Inside the square: the background (a checkerboard for transparent).
      ctx.save();
      roundRect(ctx, o, o, f, f, f * RADIUS);
      ctx.clip();
      if (bg === "transparent") checker(ctx, o, o, f);
      else {
        ctx.fillStyle = bg;
        ctx.fillRect(o, o, f, f);
      }
      ctx.restore();
      // The image, whole: what falls outside the square shows dimmed.
      ctx.save();
      ctx.translate(o, o);
      drawImageOnly(ctx, src, crop, f);
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, s, s);
      roundRectPath(ctx, o, o, f, f, f * RADIUS);
      ctx.fillStyle = "rgb(22 22 22 / 0.72)";
      ctx.fill("evenodd");
      ctx.restore();
    },
    [src, crop, bg],
  );

  // Pointers: one drags, two pinch (zoom around their midpoint, and pan with it).
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const last = useRef<{ mid: { x: number; y: number }; dist: number } | null>(null);
  const local = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const gesture = () => {
    const pts = [...pointers.current.values()];
    if (pts.length === 0) return null;
    const mid = { x: pts.reduce((a, p) => a + p.x, 0) / pts.length, y: pts.reduce((a, p) => a + p.y, 0) / pts.length };
    const dist = pts.length > 1 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0;
    return { mid, dist };
  };
  const cropRef = useRef(crop);
  cropRef.current = crop;
  const onDown = (e: PointerEvent) => {
    if (!src || !crop) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    last.current = gesture();
  };
  const onMove = (e: PointerEvent) => {
    if (!pointers.current.has(e.pointerId) || !src || !cropRef.current || frame <= 0) return;
    pointers.current.set(e.pointerId, local(e));
    const g = gesture();
    const prev = last.current;
    if (!g || !prev) return;
    let next = panBy(cropRef.current, g.mid.x - prev.mid.x, g.mid.y - prev.mid.y, frame, src.width, src.height);
    if (g.dist > 0 && prev.dist > 0) next = zoomAt(next, next.zoom * (g.dist / prev.dist), src.width, src.height, (g.mid.x - m) / frame, (g.mid.y - m) / frame);
    last.current = g;
    cropRef.current = next;
    onCrop(next);
  };
  const onUp = (e: PointerEvent) => {
    pointers.current.delete(e.pointerId);
    last.current = gesture();
  };

  // The wheel zooms around the cursor (a non-passive listener, so the page doesn't scroll).
  const onCropRef = useRef(onCrop);
  onCropRef.current = onCrop;
  const wheel = useCallback(
    (e: WheelEvent) => {
      const c = cropRef.current;
      if (!src || !c || frame <= 0) return;
      e.preventDefault();
      const r = box.current!.getBoundingClientRect();
      const next = zoomAt(c, c.zoom * Math.exp(-e.deltaY * 0.0025), src.width, src.height, (e.clientX - r.left - m) / frame, (e.clientY - r.top - m) / frame);
      cropRef.current = next;
      onCropRef.current(next);
    },
    [src, frame, m],
  );
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [wheel]);

  const onKey = (e: KeyboardEvent) => {
    if (!src || !crop || frame <= 0) return;
    const step = e.shiftKey ? NUDGE_FAST : NUDGE;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    let next: IconCrop | null = null;
    if (moves[e.key]) next = panBy(crop, moves[e.key][0], moves[e.key][1], frame, src.width, src.height);
    else if (e.key === "+" || e.key === "=") next = zoomAt(crop, crop.zoom * ZOOM_STEP, src.width, src.height);
    else if (e.key === "-" || e.key === "_") next = zoomAt(crop, crop.zoom / ZOOM_STEP, src.width, src.height);
    if (!next) return;
    e.preventDefault();
    onCrop(next);
  };

  return (
    <div
      ref={box}
      role="group"
      aria-roledescription={t("frameRole")}
      aria-label={label}
      aria-describedby={describedBy}
      aria-busy={loaded.state === "loading"}
      tabIndex={0}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onKeyDown={onKey}
      data-crop={crop ? JSON.stringify({ cx: +crop.cx.toFixed(4), cy: +crop.cy.toFixed(4), zoom: +crop.zoom.toFixed(4) }) : ""}
      data-source-size={src ? `${src.width}x${src.height}` : ""}
      className={cn(
        "relative mx-auto aspect-square w-full max-w-[18rem] touch-none overflow-hidden rounded-lg bg-[#161616] select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
        src ? "cursor-grab active:cursor-grabbing" : "cursor-default",
      )}
    >
      <canvas ref={ref} aria-hidden="true" className="absolute inset-0 size-full" />
      {loaded.state === "loading" && (
        <span className="absolute inset-0 grid place-items-center text-sm text-[#bdbdbd]" aria-live="polite">
          <span className="animate-pulse">{t("loading")}</span>
        </span>
      )}
    </div>
  );
}

function drawImageOnly(ctx: CanvasRenderingContext2D, src: IconSource, crop: IconCrop, f: number) {
  // The same placement as the saved icon (drawIcon), without its background.
  const r = drawRect(crop, src.width, src.height, f);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src.bitmap, r.x, r.y, r.width, r.height);
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  roundRectPath(ctx, x, y, w, h, r);
}

function checker(ctx: CanvasRenderingContext2D, x: number, y: number, f: number) {
  const cell = Math.max(6, Math.round(f / 24));
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(x, y, f, f);
  ctx.fillStyle = "#d9d9d9";
  for (let i = 0; i * cell < f; i++) for (let j = (i % 2); j * cell < f; j += 2) ctx.fillRect(x + j * cell, y + i * cell, cell, cell);
}
