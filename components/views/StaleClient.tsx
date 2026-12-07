"use client";

import { useEffect } from "react";
import { BUILD_DEPLOYMENT, CHECK_EVERY_MS, fullLoadTarget, isStale, markLoadingFresh, mayLoadFresh, noteChecking, noteServer, shouldCheck, type Marks } from "@/lib/ui/deployment";

// After a deploy, a long-lived tab (or the Mac app) loads the new code on its next in-app
// navigation, as a full page load (lib/ui/deployment.ts). It asks which deployment serves the site
// when it is shown or focused (at most once a minute) and every 10 minutes while visible. Nothing
// happens on a timer: only a click on an in-app link, or back/forward, becomes a full load. The
// live meeting is outside this layout (its links are full loads already), and a voice recording
// holds the page (holdPageLoad).

function marks(): Marks | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function StaleClient() {
  useEffect(() => {
    if (!BUILD_DEPLOYMENT) return;
    let disposed = false;
    const check = () => {
      if (document.visibilityState !== "visible" || !shouldCheck(Date.now())) return;
      noteChecking(Date.now());
      void fetch("/api/version", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((b: { deployment?: unknown } | null) => !disposed && noteServer(b?.deployment))
        .catch(() => {});
    };
    // Capture, on the window: before next/link's own handler starts a client navigation.
    const onClick = (e: MouseEvent) => {
      if (!isStale()) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a) return;
      const to = fullLoadTarget(e, { href: a.href, target: a.target, hasDownload: a.hasAttribute("download") }, window.location.href);
      if (!to || !mayLoadFresh(marks())) return;
      e.preventDefault();
      e.stopPropagation();
      markLoadingFresh(marks());
      window.location.assign(to);
    };
    // Back/forward: the URL has already changed, so loading it is loading the page asked for.
    const onPop = () => {
      if (!mayLoadFresh(marks())) return;
      markLoadingFresh(marks());
      window.location.reload();
    };
    const timer = setInterval(check, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onPop);
    return () => {
      disposed = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onPop);
    };
  }, []);
  return null;
}
