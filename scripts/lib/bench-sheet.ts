// The review sheet (scripts/bench-private.ts sheet): one local HTML page where a person ticks or
// fixes each drafted gold label, meeting by meeting, then exports the result as JSON
// (bench-review.json) for `npm run bench-private -- import <file>`. Progress is kept in the
// browser's localStorage. The page is written next to the private data, never into the repo.

import { CATEGORIES, type Gold } from "./bench-gold";
import { mmss } from "./notes-run";

export const CATEGORY_LABELS: Record<(typeof CATEGORIES)[number], string> = {
  my_commitment: "Mitt åtagande",
  other_commitment: "Annans åtagande",
  decision: "Beslut",
  suggestion: "Förslag (ej lovat)",
  open_question: "Öppen fråga",
  date: "Datum",
};

/** Escape for embedding JSON in a <script> tag. */
const safeJson = (x: unknown) => JSON.stringify(x).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");

export function reviewSheet(golds: (Gold & { title?: string; minutes?: number })[]): string {
  const data = golds.map((g) => ({
    meeting: g.meeting,
    title: g.title ?? g.meeting,
    minutes: g.minutes ?? null,
    me: g.me,
    items: g.items.map((i) => ({ ...i, at: i.atMs !== undefined ? mmss(i.atMs) : "" })),
  }));
  return `<!DOCTYPE html>
<html lang="sv">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bench: granska etiketter</title>
<style>
  :root { color-scheme: light dark; --bg: #fafaf9; --card: #ffffff; --tint: #f4f4f2; --text: #1c1917; --muted: #78716c; --line: #e7e5e4; --accent: #2563eb; --off: #a8a29e; }
  @media (prefers-color-scheme: dark) { :root { --bg: #0c0a09; --card: #1c1917; --tint: #292524; --text: #f5f5f4; --muted: #a8a29e; --line: #292524; --accent: #60a5fa; --off: #57534e; } }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  body { margin: 0; font: 14px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; background: var(--bg); color: var(--text); }
  main { max-width: 980px; margin: 0 auto; padding: 24px 16px 96px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .lead { color: var(--muted); margin: 0 0 20px; }
  .card { background: var(--card); border-radius: 12px; padding: 16px; margin-bottom: 16px; box-shadow: 0 1px 2px rgb(0 0 0 / .06); }
  .head { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; }
  .head h2 { font-size: 16px; margin: 0; flex: 1; }
  .meta { color: var(--muted); font-size: 12px; }
  .row { display: grid; grid-template-columns: 28px 150px 1fr; gap: 8px 10px; padding: 12px 0; border-top: 1px solid var(--line); align-items: start; }
  .row.off { opacity: .45; }
  .row .quote { grid-column: 3; color: var(--muted); font-size: 12px; }
  .row .extra { grid-column: 3; display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  input[type=text], select { font: inherit; color: inherit; background: var(--tint); border: 0; border-radius: 6px; padding: 6px 8px; width: 100%; }
  .extra input[type=text] { width: 180px; }
  input:focus-visible, select:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  label.small { font-size: 12px; color: var(--muted); display: inline-flex; gap: 4px; align-items: center; }
  button { font: inherit; border: 0; border-radius: 6px; padding: 6px 10px; background: var(--tint); color: inherit; cursor: pointer; }
  button:active { transform: scale(.98); }
  button.primary { background: var(--accent); color: white; }
  .foot { display: flex; gap: 12px; align-items: center; padding-top: 12px; border-top: 1px solid var(--line); }
  .bar { position: fixed; bottom: 0; left: 0; right: 0; background: var(--card); box-shadow: 0 -1px 3px rgb(0 0 0 / .08); padding: 10px 16px; display: flex; gap: 12px; justify-content: center; align-items: center; }
  .done-badge { font-size: 12px; color: var(--accent); }
  @media (max-width: 600px) { .head h2 { flex-basis: 100%; } .row { grid-template-columns: 28px 1fr; } .row .quote, .row .extra, .row .text { grid-column: 1 / -1; } }
  @media (prefers-reduced-motion: reduce) { button:active { transform: none; } }
</style>
</head>
<body>
<main>
  <h1>Granska bench-etiketterna</h1>
  <p class="lead">Utkast från en billig modell. Bocka ur det som är fel, rätta kategori/ägare/datum, lägg till det som saknas. Viktigast: ett <b>förslag</b> som inte blev lovat ska vara "Förslag", aldrig ett åtagande. Kryssa "Klar" per möte och tryck Exportera. Sparas automatiskt i webbläsaren.</p>
  <div id="app"></div>
</main>
<div class="bar"><span id="progress" class="meta"></span><button class="primary" id="export">Exportera bench-review.json</button></div>
<script>
const DATA = ${safeJson(data)};
const LABELS = ${safeJson(CATEGORY_LABELS)};
const KEY = "bench-review-v1";
const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
const state = DATA.map((m) => saved[m.meeting] || {
  meeting: m.meeting, done: false,
  items: m.items.map((i) => ({ id: i.id, keep: true, category: i.category, text: i.text, owner: i.owner || "", due: i.due || "", claude_can_start: !!i.claude_can_start })),
});
const save = () => { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(state.map((s) => [s.meeting, s])))); progress(); };
const progress = () => { document.getElementById("progress").textContent = state.filter((s) => s.done).length + " av " + state.length + " möten klara"; };
const el = (tag, props = {}, kids = []) => { const e = Object.assign(document.createElement(tag), props); for (const k of kids) e.append(k); return e; };
function render() {
  const app = document.getElementById("app"); app.textContent = "";
  DATA.forEach((m, mi) => {
    const s = state[mi];
    const card = el("section", { className: "card" });
    card.append(el("div", { className: "head" }, [el("h2", { textContent: m.title }), el("span", { className: "meta", textContent: (m.minutes ? m.minutes + " min · " : "") + "inspelad av " + (m.me || "–") }), el("span", { className: "done-badge", textContent: s.done ? "✓ Klar" : "" })]));
    const orig = new Map(m.items.map((i) => [i.id, i]));
    s.items.forEach((it) => {
      const o = orig.get(it.id) || {};
      const row = el("div", { className: "row" + (it.keep ? "" : " off") });
      const keep = el("input", { type: "checkbox", checked: it.keep, title: "Behåll" }); keep.setAttribute("aria-label", "Behåll etiketten");
      keep.onchange = () => { it.keep = keep.checked; row.classList.toggle("off", !it.keep); save(); };
      const cat = el("select"); cat.setAttribute("aria-label", "Kategori");
      for (const [k, v] of Object.entries(LABELS)) cat.append(el("option", { value: k, textContent: v, selected: it.category === k }));
      const text = el("input", { type: "text", value: it.text, className: "text" }); text.setAttribute("aria-label", "Text");
      text.oninput = () => { it.text = text.value; save(); };
      const owner = el("input", { type: "text", value: it.owner, placeholder: "ägare" }); owner.setAttribute("aria-label", "Ägare");
      owner.oninput = () => { it.owner = owner.value; save(); };
      const due = el("input", { type: "text", value: it.due, placeholder: "datum/deadline" }); due.setAttribute("aria-label", "Datum");
      due.oninput = () => { it.due = due.value; save(); };
      const ccs = el("input", { type: "checkbox", checked: it.claude_can_start });
      ccs.onchange = () => { it.claude_can_start = ccs.checked; save(); };
      const ccsLabel = el("label", { className: "small" }, [ccs, "Claude kan börja"]);
      const sync = () => { const c = it.category.endsWith("commitment"); owner.hidden = !c; ccsLabel.hidden = !c; due.hidden = !(c || it.category === "date"); };
      cat.onchange = () => { it.category = cat.value; sync(); save(); };
      sync();
      row.append(keep, cat, text, el("div", { className: "extra" }, [owner, due, ccsLabel]));
      if (o.quote || o.at) row.append(el("div", { className: "quote", textContent: (o.at ? "[" + o.at + "] " : "") + (o.quote ? "“" + o.quote + "”" : "") }));
      card.append(row);
    });
    const add = el("button", { textContent: "+ Lägg till saknad etikett" });
    add.onclick = () => { s.items.push({ id: "N" + (s.items.length + 1) + "-" + Date.now().toString(36), keep: true, category: "my_commitment", text: "", owner: m.me || "", due: "", claude_can_start: false }); save(); render(); };
    const done = el("input", { type: "checkbox", checked: s.done }); done.onchange = () => { s.done = done.checked; save(); render(); };
    card.append(el("div", { className: "foot" }, [add, el("label", { className: "small" }, [done, "Klar: jag har gått igenom alla etiketter i mötet"])]));
    app.append(card);
  });
  progress();
}
document.getElementById("export").onclick = () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const a = el("a", { href: URL.createObjectURL(blob), download: "bench-review.json" }); a.click();
};
render();
</script>
</body>
</html>
`;
}
