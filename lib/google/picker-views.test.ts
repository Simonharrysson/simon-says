import { describe, expect, it } from "vitest";
import { DOC_MIME, FOLDER_MIME, PDF_MIME, pickerViews, type DocsView, type PickerViewNs } from "./picker-views";

/** A fake google.picker.DocsView that records every setter call. */
class FakeView {
  calls: Record<string, unknown> = {};
  constructor(readonly viewId: unknown) {}
  private set(name: string, v: unknown): DocsView {
    this.calls[name] = v;
    return this as unknown as DocsView;
  }
  setMimeTypes(m: string) { return this.set("mimeTypes", m); }
  setParent(id: string) { return this.set("parent", id); }
  setSelectFolderEnabled(on: boolean) { return this.set("selectFolder", on); }
  setIncludeFolders(on: boolean) { return this.set("includeFolders", on); }
  setMode(mode: unknown) { return this.set("mode", mode); }
  setEnableDrives(on: boolean) { return this.set("drives", on); }
  setOwnedByMe(me: boolean) { return this.set("ownedByMe", me); }
  setLabel(label: string) { return this.set("label", label); }
}

const ns = { DocsView: FakeView, ViewId: { DOCS: "DOCS", FOLDERS: "FOLDERS" } } as unknown as PickerViewNs;
const shape = (views: DocsView[]): Record<string, unknown>[] => views.map((v) => ({ id: (v as unknown as FakeView).viewId, ...(v as unknown as FakeView).calls }));

const labels = { myDrive: "Min enhet", sharedWithMe: "Delade med mig", sharedDrives: "Delade enheter", folder: "Mappen" };

const folderBase = { id: "FOLDERS", mimeTypes: FOLDER_MIME, includeFolders: true, selectFolder: true };

describe("pickerViews", () => {
  it("folder mode: Min enhet, Delade med mig, Delade enheter, in that order, all selectable", () => {
    expect(shape(pickerViews(ns, { mode: "folder" }, labels))).toEqual([
      { ...folderBase, parent: "root", label: "Min enhet" },
      { ...folderBase, ownedByMe: false, label: "Delade med mig" },
      { ...folderBase, drives: true, label: "Delade enheter" },
    ]);
  });

  it("every tab has its own label (the Picker's own names repeat: Mappar, Mappar)", () => {
    for (const mode of ["folder", "doc", "docs-multi", "doc-or-pdf"] as const) {
      const names = shape(pickerViews(ns, { mode, parentId: "f1" }, labels)).map((v) => v.label);
      expect(names.every(Boolean)).toBe(true);
      expect(new Set(names).size).toBe(names.length);
    }
  });

  it("folder mode never shows only shared drives (the #64 regression)", () => {
    const views = shape(pickerViews(ns, { mode: "folder" }, labels));
    expect(views.filter((v) => !("drives" in v))).toHaveLength(2);
  });

  it("doc mode: the folder first, then Min enhet, Delade med mig, Delade enheter", () => {
    expect(shape(pickerViews(ns, { mode: "doc", parentId: "f1" }, labels))).toEqual([
      { id: "DOCS", mimeTypes: DOC_MIME, parent: "f1", label: "Mappen" },
      { id: "DOCS", mimeTypes: DOC_MIME, ownedByMe: true, label: "Min enhet" },
      { id: "DOCS", mimeTypes: DOC_MIME, ownedByMe: false, label: "Delade med mig" },
      { id: "DOCS", mimeTypes: DOC_MIME, drives: true, label: "Delade enheter" },
    ]);
  });

  it("doc-or-pdf without a folder: Docs and PDFs in three tabs", () => {
    const views = shape(pickerViews(ns, { mode: "doc-or-pdf" }, labels));
    expect(views.map((v) => v.label)).toEqual(["Min enhet", "Delade med mig", "Delade enheter"]);
    for (const v of views) expect(v.mimeTypes).toBe(`${DOC_MIME},${PDF_MIME}`);
  });
});
