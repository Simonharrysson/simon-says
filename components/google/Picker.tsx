"use client";

import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { startDriveConsent } from "@/app/(app)/drive-consent-actions";
import { pickerViews, type DocsView, type PickerMode } from "@/lib/google/picker-views";
import { driveConsentHandoffHref, inDesktopApp } from "@/lib/desktop/app-bridge";

// The Google Picker (drive.file): the user picks a Doc or a folder in Google's own dialog, which
// grants our app access to exactly that file. The access token comes from
// POST /api/google/picker-token (the user's own grant, or the förening's Drive account for the
// admin who connected it; never the refresh token). Sign-in asks for no Drive (2026-12-04): with no
// grant yet, the server answers `drive_consent` and the browser goes to Google's consent for the
// person's own Drive (drive.file only) at that moment, then comes back to the same page. The tabs (Min enhet, Delade med mig, Delade
// enheter) come from lib/google/picker-views.ts.

export type { PickerMode };

export interface PickedFile {
  id: string;
  name: string;
  mimeType: string;
  parentId?: string;
}

export interface PickerOptions {
  mode: PickerMode;
  /** Open in this folder (a doc mode). */
  parentId?: string;
  title: string;
}

/** Why the Picker could not open: the server's code and Swedish message. */
export class PickerError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "PickerError";
  }
}

const GAPI_SRC = "https://apis.google.com/js/api.js";

/* Minimal typings for the parts of google.picker we use. */
interface PickerDoc {
  id: string;
  name?: string;
  mimeType?: string;
  parentId?: string;
}
interface PickerResponse {
  action: string;
  docs?: PickerDoc[];
}
interface PickerBuilder {
  addView(v: DocsView): PickerBuilder;
  enableFeature(f: unknown): PickerBuilder;
  setOAuthToken(t: string): PickerBuilder;
  setDeveloperKey(k: string): PickerBuilder;
  setAppId(id: string): PickerBuilder;
  setLocale(l: string): PickerBuilder;
  setTitle(t: string): PickerBuilder;
  setCallback(cb: (r: PickerResponse) => void): PickerBuilder;
  build(): { setVisible(v: boolean): void; dispose(): void };
}
interface PickerNs {
  DocsView: new (viewId?: unknown) => DocsView;
  PickerBuilder: new () => PickerBuilder;
  ViewId: { DOCS: unknown; FOLDERS: unknown };
  Feature: { MULTISELECT_ENABLED: unknown; SUPPORT_DRIVES: unknown };
  Action: { PICKED: string; CANCEL: string };
  DocsViewMode: { LIST: unknown };
}
declare global {
  interface Window {
    gapi?: { load(name: string, cb: { callback: () => void; onerror?: () => void } | (() => void)): void };
    google?: { picker?: PickerNs };
  }
}

let loading: Promise<PickerNs> | null = null;

/** Load api.js once and then the picker module. */
function loadPicker(): Promise<PickerNs> {
  if (window.google?.picker) return Promise.resolve(window.google.picker);
  loading ??= new Promise<PickerNs>((resolve, reject) => {
    const withGapi = () =>
      window.gapi!.load("picker", {
        callback: () => (window.google?.picker ? resolve(window.google.picker) : reject(new Error("picker missing"))),
        onerror: () => reject(new Error("picker load failed")),
      });
    if (window.gapi) return withGapi();
    const script = document.createElement("script");
    // A failed earlier attempt left its tag behind: replace it.
    document.querySelectorAll(`script[src="${GAPI_SRC}"]`).forEach((el) => el.remove());
    script.src = GAPI_SRC;
    script.async = true;
    script.onload = withGapi;
    script.onerror = () => reject(new Error("api.js load failed"));
    document.head.appendChild(script);
  }).catch((err) => {
    loading = null; // a later call may retry
    throw err;
  });
  return loading;
}

/**
 * A route answered `drive_consent` (this person has no Drive grant of their own): go to Google's
 * consent for drive.file and come back to this page. False when it could not start.
 */
export async function askDriveConsent(): Promise<boolean> {
  // The Mac app: Google's consent can't run in its window; this page opens in the browser instead.
  if (inDesktopApp()) {
    window.location.assign(driveConsentHandoffHref(`${window.location.pathname}${window.location.search}`));
    return true;
  }
  const consent = await startDriveConsent(`${window.location.pathname}${window.location.search}`).catch(() => ({ url: null }));
  if (!consent.url) return false;
  window.location.assign(consent.url);
  return true;
}

type PickerCopy = { offline: string; failed: string; toGoogle: string };

async function pickerToken(copy: PickerCopy, orgId: string | undefined): Promise<{ accessToken: string; developerKey: string; appId: string }> {
  let res: Response;
  try {
    res = await fetch("/api/google/picker-token", {
      method: "POST",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(orgId ? { orgId } : {}),
    });
  } catch {
    throw new PickerError("network", copy.offline);
  }
  const json = (await res.json().catch(() => null)) as
    | { accessToken?: string; developerKey?: string; appId?: string; error?: string; message?: string }
    | null;
  if (json?.error === "drive_consent") {
    // No Drive grant yet: ask Google now, for the files this person picks, and come back here.
    if (!(await askDriveConsent())) throw new PickerError("picker_failed", copy.failed);
    throw new PickerError("drive_consent", copy.toGoogle);
  }
  if (!res.ok || !json?.accessToken || !json.developerKey || !json.appId) {
    throw new PickerError(json?.error ?? "picker_failed", json?.message ?? copy.failed);
  }
  return { accessToken: json.accessToken, developerKey: json.developerKey, appId: json.appId };
}

/**
 * `open()` resolves with the picked files, or null when the user cancelled. It throws a
 * `PickerError` (message in the UI language) when the token or Google's script is unavailable. `ready`
 * turns true once Google's script has loaded (it starts loading on mount).
 */
export function usePicker(scope: { orgId?: string } = {}): {
  ready: boolean;
  open(opts: PickerOptions): Promise<PickedFile[] | null>;
} {
  const t = useTranslations("common.picker");
  const locale = useLocale();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let live = true;
    loadPicker().then(
      () => live && setReady(true),
      () => {}, // open() reports it
    );
    return () => {
      live = false;
    };
  }, []);

  const open = useCallback(async (opts: PickerOptions): Promise<PickedFile[] | null> => {
    const [picker, token] = await Promise.all([
      loadPicker().catch(() => {
        throw new PickerError("picker_load", t("loadFailed"));
      }),
      // In a förening: the server decides whose Drive the Picker shows (its connected account, for the admin who connected it).
      pickerToken({ offline: t("offline"), failed: t("failed"), toGoogle: t("toGoogle") }, scope.orgId),
    ]);
    setReady(true);

    const views: DocsView[] = pickerViews(picker, opts, {
      myDrive: t("tabs.myDrive"),
      sharedWithMe: t("tabs.sharedWithMe"),
      sharedDrives: t("tabs.sharedDrives"),
      folder: t("tabs.folder"),
    });

    return new Promise<PickedFile[] | null>((resolve) => {
      let builder = new picker.PickerBuilder();
      for (const v of views) builder = builder.addView(v);
      builder = builder
        .setOAuthToken(token.accessToken)
        .setDeveloperKey(token.developerKey)
        .setAppId(token.appId)
        .setLocale(locale)
        .setTitle(opts.title)
        // Shared-drive items in results (deprecated in the reference, kept as a belt; the
        // "Delade enheter" tab itself comes from setEnableDrives).
        .enableFeature(picker.Feature.SUPPORT_DRIVES);
      if (opts.mode === "docs-multi") builder = builder.enableFeature(picker.Feature.MULTISELECT_ENABLED);
      const dialog = builder
        .setCallback((r) => {
          if (r.action === picker.Action.PICKED) {
            dialog.dispose();
            resolve(
              (r.docs ?? []).map((d) => ({
                id: d.id,
                name: d.name ?? "",
                mimeType: d.mimeType ?? "",
                ...(d.parentId ? { parentId: d.parentId } : {}),
              })),
            );
          } else if (r.action === picker.Action.CANCEL) {
            dialog.dispose();
            resolve(null);
          }
        })
        .build();
      dialog.setVisible(true);
    });
  }, [t, locale, scope.orgId]);

  return { ready, open };
}
