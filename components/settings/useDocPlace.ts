"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { DocPlace } from "@/components/onboarding/DocPlaceTiles";
import { useSavedValue } from "@/components/settings/SaveState";
import { setDocModeAction } from "@/app/(app)/orgs/settings-actions";
import type { DocMode } from "@/lib/orgs/doc-mode";

/**
 * The "Var ska mötesdokumenten ligga?" tiles, saved (0074): Google Drive → `drive`, Ladda upp →
 * `simon_says`, on change (the settings' one save model, its "Sparat" through `status`). Admins only
 * (the action and the database check). OneDrive never saves (its tile is "Kommer snart").
 */
export function useDocPlace(orgId: string, saved: DocMode, opts: { onSaved?: (place: DocPlace) => void } = {}) {
  const router = useRouter();
  const setting = useSavedValue<DocMode>(saved, async (mode) => {
    const r = await setDocModeAction(orgId, mode);
    if (r.ok) router.refresh();
    // Confirmed by the server (Kom igång's check moment waits for this, never for the click).
    if (r.ok) opts.onSaved?.(mode === "simon_says" ? "upload" : "drive");
    return r.ok ? null : r.message;
  });
  const [moved, setMoved] = useState(false);
  const place: DocPlace = setting.value === "simon_says" ? "upload" : "drive";
  const choose = (p: DocPlace) => {
    if (p === "onedrive") return;
    const mode: DocMode = p === "upload" ? "simon_says" : "drive";
    if (mode !== setting.value) setMoved(true);
    setting.change(mode);
  };
  return { place, choose, status: setting.status, moved };
}
