// Which tabs the Google Picker shows (components/google/Picker.tsx). Pure, so it is unit-tested.
//
// The Picker draws one tab per view. Left to itself it names a tab after the view type ("Mappar",
// "Mappar", "Delade enheter"), so every view gets its own label (View.setLabel, marked deprecated
// in the reference but still honoured): Min enhet, Delade med mig, Delade enheter. Per the DocsView
// reference, setEnableDrives must not be combined with setParent or setOwnedByMe (it overrides
// setParent; with setOwnedByMe(true) there are no results), so each tab is its own view:
// https://developers.google.com/workspace/drive/picker/reference/picker.docsview
//
// drive.file covers files "that the user shares with an app while using the Google Picker API"
// (api-specific-auth). Google's docs don't spell out folders; this app already creates meeting Docs
// in a Picker-picked folder under drive.file (lib/docs/create.ts), and a folder picked in "Delade
// med mig" is granted the same way. Creating in it still needs the account to have edit rights.

export type PickerMode = "doc" | "folder" | "docs-multi" | "doc-or-pdf";

export interface DocsView {
  setMimeTypes(m: string): DocsView;
  setParent(id: string): DocsView;
  setSelectFolderEnabled(on: boolean): DocsView;
  setIncludeFolders(on: boolean): DocsView;
  setMode(mode: unknown): DocsView;
  setEnableDrives(on: boolean): DocsView;
  setOwnedByMe(me: boolean): DocsView;
  setLabel(label: string): DocsView;
}

/** The tab names, in the UI language (common.picker.tabs). */
export interface PickerTabLabels {
  myDrive: string;
  sharedWithMe: string;
  sharedDrives: string;
  /** The folder a doc mode opens in. */
  folder: string;
}

export interface PickerViewNs {
  DocsView: new (viewId?: unknown) => DocsView;
  ViewId: { DOCS: unknown; FOLDERS: unknown };
}

export const FOLDER_MIME = "application/vnd.google-apps.folder";
export const DOC_MIME = "application/vnd.google-apps.document";
export const PDF_MIME = "application/pdf";

export function pickerViews(picker: PickerViewNs, opts: { mode: PickerMode; parentId?: string }, labels: PickerTabLabels): DocsView[] {
  if (opts.mode === "folder") {
    const folders = () =>
      new picker.DocsView(picker.ViewId.FOLDERS).setMimeTypes(FOLDER_MIME).setIncludeFolders(true).setSelectFolderEnabled(true);
    return [
      // "Min enhet": the user's own Drive from its root, navigable folder by folder.
      folders().setParent("root").setLabel(labels.myDrive),
      // "Delade med mig": folders someone else owns and shared with the user.
      folders().setOwnedByMe(false).setLabel(labels.sharedWithMe),
      // "Delade enheter": shared drives and their folders.
      folders().setEnableDrives(true).setLabel(labels.sharedDrives),
    ];
  }
  const mimes = opts.mode === "doc-or-pdf" ? `${DOC_MIME},${PDF_MIME}` : DOC_MIME;
  const docs = () => new picker.DocsView(picker.ViewId.DOCS).setMimeTypes(mimes);
  return [
    // The folder first (when given), so its Docs are at hand.
    ...(opts.parentId ? [docs().setParent(opts.parentId).setLabel(labels.folder)] : []),
    // Then the same three places as for a folder, so a Doc kept elsewhere can still be picked.
    docs().setOwnedByMe(true).setLabel(labels.myDrive),
    docs().setOwnedByMe(false).setLabel(labels.sharedWithMe),
    docs().setEnableDrives(true).setLabel(labels.sharedDrives),
  ];
}
