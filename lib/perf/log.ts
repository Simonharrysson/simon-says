// Server render timings for the speed harness (e2e/desktop/speed.spec.ts): one line per page
// render with how long its reads took, only when PERF_LOG is "1" (the desktop harness sets it;
// never in production). No data, only the page's name and milliseconds.

export function perfLog(page: string, startedAt: number, marks: Record<string, number> = {}): void {
  if (process.env.PERF_LOG !== "1") return;
  const parts = Object.entries(marks).map(([k, at]) => `${k}=${at - startedAt}ms`);
  console.log(`perf ${page} total=${Date.now() - startedAt}ms ${parts.join(" ")}`.trim());
}
