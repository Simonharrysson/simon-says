// Pure Docs request builders (no Google client), so code that browser bundles reach
// (lib/docs/format-render.ts via the start-card preview) never pulls in googleapis.
// lib/google/docs.ts re-exports these.
import type { docs_v1 } from "@googleapis/docs";

export type DocsRequest = docs_v1.Schema$Request;

export function replaceRange(tabId: string, name: string, text: string): DocsRequest {
  return { replaceNamedRangeContent: { namedRangeName: name, text, tabsCriteria: { tabIds: [tabId] } } };
}
