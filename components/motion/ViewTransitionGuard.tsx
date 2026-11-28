"use client";

import { useEffect } from "react";
import { isSkippedViewTransition } from "@/lib/motion-skip";

/**
 * Swallows only a view transition the browser skipped (lib/motion-skip.ts): a capture listener on
 * window runs before the app's other error listeners (Next's overlay among them) and stops just
 * that error. Every other error goes on as before.
 */
export function ViewTransitionGuard() {
  useEffect(() => {
    const onError = (e: ErrorEvent) => {
      if (!isSkippedViewTransition(e.error)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const onRejection = (e: PromiseRejectionEvent) => {
      if (!isSkippedViewTransition(e.reason)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("error", onError, true);
    window.addEventListener("unhandledrejection", onRejection, true);
    return () => {
      window.removeEventListener("error", onError, true);
      window.removeEventListener("unhandledrejection", onRejection, true);
    };
  }, []);
  return null;
}
