"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { BUILD_DEPLOYMENT, CHECK_EVERY_MS, markLoadingFresh, mayLoadFresh, noteChecking, noteServer, popLeavesPage, sessionMarks, shouldCheck } from "@/lib/ui/deployment";

// After a deploy, a long-lived tab (or the Mac app) loads the new code on its next client
// navigation, as a full page load (lib/ui/deployment.ts). It asks which deployment serves the site
// when it is shown or focused (at most once a minute) and every 10 minutes while visible. Nothing
// happens on a timer: only a link next/link would navigate (AppLink and the org tabs, through
// `loadFreshOnNavigate`) or back/forward to another page becomes a full load. The live meeting is
// outside this layout (its links are full loads already), and a voice recording holds the page
// (holdPageLoad).

export function StaleClient() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  /** The page showing (path + search), as of the last render: what back/forward leaves. */
  const shown = useRef("");
  useEffect(() => {
    shown.current = `${pathname}${search ? `?${search}` : ""}`;
  }, [pathname, search]);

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
    // Back/forward: the URL has already changed, so loading it is loading the page asked for.
    const onPop = () => {
      if (!popLeavesPage(shown.current, window.location.pathname + window.location.search)) return;
      const marks = sessionMarks();
      if (!mayLoadFresh(marks)) return;
      markLoadingFresh(marks);
      window.location.reload();
    };
    const timer = setInterval(check, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("popstate", onPop);
    return () => {
      disposed = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("popstate", onPop);
    };
  }, []);
  return null;
}
