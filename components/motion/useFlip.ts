"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";
import { EASE_SPRING, reducedMotion } from "@/lib/motion";

/**
 * FLIP for a list whose rows change order (an agenda point moved up, a ticked task moving to the
 * done ones): rows marked `data-flip="<key>"` that moved slide from where they were. `keys` are
 * the rows in order; only when they change are positions read, during render, i.e. just before
 * React changes the DOM (so typing in a row costs nothing, and a sibling's earlier height
 * animation can't fake a move). Transform only.
 */
export function useFlip<T extends HTMLElement>(ref: RefObject<T | null>, keys: readonly string[]) {
  useFlipXY(ref, keys, false);
}

/** The same for a grid (cards reflowing across columns): moves in both directions. */
export function useFlipGrid<T extends HTMLElement>(ref: RefObject<T | null>, keys: readonly string[]) {
  useFlipXY(ref, keys, true);
}

function useFlipXY<T extends HTMLElement>(ref: RefObject<T | null>, keys: readonly string[], xy: boolean) {
  const sig = keys.join("\n");
  const last = useRef(sig);
  const before = useRef<Map<string, { x: number; y: number }> | null>(null);
  if (sig !== last.current) {
    // Render-phase read (like getSnapshotBeforeUpdate): the DOM still shows the last commit.
    before.current = ref.current ? positions(ref.current) : null;
    last.current = sig;
  }

  useLayoutEffect(() => {
    const list = ref.current;
    const prev = before.current;
    before.current = null;
    if (!list || !prev || reducedMotion()) return;
    for (const [key, at] of positions(list)) {
      const was = prev.get(key);
      if (!was) continue;
      const dx = xy ? was.x - at.x : 0;
      const dy = was.y - at.y;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      const el = list.querySelector<HTMLElement>(`:scope > [data-flip="${CSS.escape(key)}"]`);
      el?.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }], { duration: 550, easing: EASE_SPRING, id: "flip" });
    }
  }, [sig, ref, xy]);
}

function positions(list: HTMLElement): Map<string, { x: number; y: number }> {
  const box = list.getBoundingClientRect();
  const out = new Map<string, { x: number; y: number }>();
  for (const el of list.querySelectorAll<HTMLElement>(":scope > [data-flip]")) {
    const r = el.getBoundingClientRect();
    out.set(el.dataset.flip!, { x: r.left - box.left, y: r.top - box.top });
  }
  return out;
}
