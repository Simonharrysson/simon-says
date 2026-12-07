"use client";

import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { reducedMotion } from "@/lib/motion";

type Box = { x: number; y: number; w: number; h: number };
type Mark = { box: Box | null; snap: boolean };

const SLIDE = "transform var(--dur-spring) var(--ease-spring), width var(--dur-spring) var(--ease-spring)";

function measure(root: HTMLElement, key: string | null | undefined): Box | null {
  if (!key) return null;
  const el = root.querySelector<HTMLElement>(`[data-slider-key="${CSS.escape(key)}"]`);
  if (!el) return null;
  const r = root.getBoundingClientRect();
  const b = el.getBoundingClientRect();
  return { x: b.left - r.left, y: b.top - r.top, w: b.width, h: b.height };
}

/** The hover pill moves fast and plainly (it follows a hand, so it must never trail it). */
const HOVER_SLIDE = "transform 160ms var(--ease-out), width 160ms var(--ease-out), opacity 120ms ease";

const HOVER_START: CSSProperties = { opacity: 0 };

/**
 * A sliding active marker and hover pill for a row of links (the top rail, a förening's tabs):
 * one element each, moved with transform (width follows; both are absolutely placed, so nothing
 * else lays out). Items carry `data-slider-key`. Until the first measure (the server HTML, no JS)
 * the links' own `aria-current` styles show; once measured, the container gets `data-slider` and
 * CSS hands the look over to the marker (app/globals.css "Sliders").
 *
 * The active marker follows `active` through React (it changes on a click) on the app's spring;
 * the first placement, a resize and a font swap snap. The hover pill never renders anything: a
 * pointer moving over the row writes its transform and width straight to the element (attach
 * `hoverRef`), from item boxes measured once and again only after a resize, so hovering costs no
 * React render and no layout read. It is for a mouse only (touch "hovers" on tap), fades in where
 * it enters and slides between items in 160 ms.
 */
export function useSlider<T extends HTMLElement>(active: string | undefined) {
  const ref = useRef<T>(null);
  const hoverRef = useRef<HTMLSpanElement>(null);
  const [activeMark, setActive] = useState<Mark>({ box: null, snap: true });
  const last = useRef<{ active?: string }>({});
  /** Item boxes by key, relative to the row; cleared whenever the row or an item resizes. */
  const boxes = useRef(new Map<string, Box | null>());
  const hover = useRef<{ key: string | null; shown: boolean }>({ key: null, shown: false });
  const activeKey = useRef(active);
  activeKey.current = active;

  const boxOf = useCallback((key: string): Box | null => {
    const root = ref.current;
    if (!root) return null;
    if (!boxes.current.has(key)) boxes.current.set(key, measure(root, key));
    return boxes.current.get(key) ?? null;
  }, []);

  /** Moves the hover pill to `key` (null: away), without React. */
  const showHover = useCallback(
    (key: string | null) => {
      const mark = hoverRef.current;
      if (!mark) return;
      const box = key ? boxOf(key) : null;
      const visible = Boolean(box) && key !== activeKey.current;
      if (box && key !== hover.current.key) {
        // Entering the row (or leaving the active item, where the pill hid): appear where the
        // pointer is. Moving along the row from a shown pill: slide.
        mark.style.transition = !hover.current.shown || reducedMotion() ? "opacity 120ms ease" : HOVER_SLIDE;
        mark.style.width = `${box.w}px`;
        mark.style.height = `${box.h}px`;
        mark.style.transform = `translate(${box.x}px, ${box.y}px)`;
      }
      mark.style.opacity = visible ? "1" : "0";
      hover.current = { key: box ? key : null, shown: visible };
    },
    [boxOf],
  );

  const place = useCallback(
    (resized: boolean) => {
      const root = ref.current;
      if (!root) return;
      if (resized) boxes.current.clear();
      const prev = last.current;
      setActive((m) => ({ box: measure(root, active), snap: resized || !m.box || prev.active === undefined || reducedMotion() }));
      last.current = { active };
    },
    [active],
  );

  useLayoutEffect(() => place(false), [place]);
  // The active item changed under the pointer: the pill steps aside for the marker (or comes back).
  useLayoutEffect(() => {
    if (hover.current.key) showHover(hover.current.key);
  }, [active, showHover]);

  // Fonts, wrapping and window size move the items without a change of item: follow, don't slide.
  const placeRef = useRef(place);
  placeRef.current = place;
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    let first = true; // observe() reports every size once: nothing has changed yet
    const ro = new ResizeObserver(() => {
      if (first) first = false;
      else placeRef.current(true);
    });
    ro.observe(root);
    root.querySelectorAll("[data-slider-key]").forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, []);

  const style = (mark: Mark, visible: boolean): CSSProperties =>
    mark.box
      ? {
          width: mark.box.w,
          height: mark.box.h,
          transform: `translate(${mark.box.x}px, ${mark.box.y}px)`,
          opacity: visible ? 1 : 0,
          transition: mark.snap ? "opacity 150ms ease" : `${SLIDE}, opacity 150ms ease`,
        }
      : { opacity: 0 };

  return {
    ref,
    hoverRef,
    ready: activeMark.box !== null,
    activeStyle: style(activeMark, activeMark.box !== null),
    /** The hover pill's first style (hidden); after that it is moved directly (`hoverRef`). */
    hoverStyle: HOVER_START,
    hoverProps: {
      onPointerOver: (e: PointerEvent) => {
        if (e.pointerType !== "mouse") return;
        const key = (e.target as Element).closest<HTMLElement>("[data-slider-key]")?.dataset.sliderKey ?? null;
        if (key && key !== hover.current.key) showHover(key);
      },
      onPointerLeave: () => showHover(null),
    },
  };
}
