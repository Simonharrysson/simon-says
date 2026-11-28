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
}

const ns = { DocsView: FakeView, ViewId: { DOCS: "DOCS", FOLDERS: "FOLDERS" } } as unknown as PickerViewNs;
const shape = (views: DocsView[]): Record<string, unknown>[] => views.map((v) => ({ id: (v as unknown as FakeView).viewId, ...(v as unknown as FakeView).calls }));

const folderBase = { id: "FOLDERS", mimeTypes: FOLDER_MIME, includeFolders: true, selectFolder: true };

describe("pickerViews", () => {
  it("folder mode: Min enhet, Delade med mig, Delade enheter, in that order, all selectable", () => {
    expect(shape(pickerViews(ns, { mode: "folder" }))).toEqual([
      { ...folderBase, parent: "root" },
      { ...folderBase, ownedByMe: false },
      { ...folderBase, drives: true },
    ]);
  });

  it("folder mode never shows only shared drives (the #64 regression)", () => {
    const views = shape(pickerViews(ns, { mode: "folder" }));
    expect(views.filter((v) => !("drives" in v))).toHaveLength(2);
  });

  it("doc mode: the folder first, then all Docs, shared with me, shared drives", () => {
    expect(shape(pickerViews(ns, { mode: "doc", parentId: "f1" }))).toEqual([
      { id: "DOCS", mimeTypes: DOC_MIME, parent: "f1" },
      { id: "DOCS", mimeTypes: DOC_MIME },
      { id: "DOCS", mimeTypes: DOC_MIME, ownedByMe: false },
      { id: "DOCS", mimeTypes: DOC_MIME, drives: true },
    ]);
  });

  it("doc-or-pdf without a folder: Docs and PDFs in three tabs", () => {
    const views = shape(pickerViews(ns, { mode: "doc-or-pdf" }));
    expect(views).toHaveLength(3);
    for (const v of views) expect(v.mimeTypes).toBe(`${DOC_MIME},${PDF_MIME}`);
  });
});
