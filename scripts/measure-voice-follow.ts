/**
 * Konto → "Din röst": does the highlight keep up with the reader, and does it ever run ahead? A
 * reader made with macOS `say` (scripts/voice-follow-scenarios.ts: straight on, quick, slow with
 * breaths at the commas, and hesitating just before a sentence's last word) is played into the page
 * as its microphone (Chrome's fake capture device), and the page is timed from the outside: when
 * the voice starts, when the highlight moves to each sentence, when it reaches each word. No
 * product instrumentation, so the same script measures any commit.
 *
 * It drives the design gallery's Recorder (/design?vy=account-voice-none: the real component, no
 * database needed) under `next dev`. /api/voice/follow is answered here: a real single-use
 * ElevenLabs token minted by this script (the same mint as the route), after a delay that stands in
 * for the route's own work: `--route-ms`. So the transcript is the real one.
 *
 *   ELEVENLABS_API_KEY=… npx tsx scripts/measure-voice-follow.ts \
 *     [--url http://127.0.0.1:3200] [--runs 2] [--scenarios flow180,fast220,slow140,hesitate] [--route-ms 400]
 *
 * Per sentence change it reports: the lag from the reader starting the next sentence (and from
 * finishing this one), and an EARLY mark when the highlight left a sentence before its last word
 * was said, or lit a word before it was said. Costs: one ≤35 s realtime session per run (about
 * $0.002 each at $0.22 an hour).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, type Page } from "playwright-core";
import svAccount from "../lib/i18n/messages/sv/account.json";
import { buildReader, SCENARIOS, type Timeline } from "./voice-follow-scenarios";

const FOLLOW_MAX_SECONDS = 35;
/** Onset detection in the page and in the file differ by up to this much: closer than it is not "early". */
const TOLERANCE_MS = 120;
const fakeWs = process.argv.includes("--ws") ? process.argv[process.argv.indexOf("--ws") + 1] : null;
const WS_URL =
  "wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v3_live&multilang_mode=true&audio_format=pcm_16000&commit_strategy=vad";

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i !== -1 && process.argv[i + 1]) return process.argv[i + 1];
  if (fallback === undefined) throw new Error(`--${name} is required`);
  return fallback;
}

async function mint(key: string): Promise<string> {
  const res = await fetch(`https://api.elevenlabs.io/v1/single-use-token/realtime_scribe?max_session_duration_seconds=${FOLLOW_MAX_SECONDS}`, {
    method: "POST",
    headers: { "xi-api-key": key },
  });
  if (!res.ok) throw new Error(`mint: ${res.status}`);
  return ((await res.json()) as { token: string }).token;
}

/** In the page before any script: stamps (performance.now()) of the press, the voice, the socket and the cursor. */
function probe() {
  const w = window as unknown as { __m: Record<string, unknown> & { cursor: [number, number, number][]; partials: [number, string][] } };
  const m = (w.__m = { cursor: [], partials: [] } as unknown as typeof w.__m);
  const stamp = (k: string) => m[k] ?? (m[k] = performance.now());
  document.addEventListener(
    "click",
    (e) => {
      if ((e.target as Element | null)?.closest?.("button")?.textContent?.includes("Spela in min röst")) stamp("click");
    },
    true,
  );
  const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => {
    stamp("gumCall");
    const stream = await gum(c);
    stamp("gumDone");
    // The voice's onset, from an analyser of our own on the same stream.
    const ctx = new AudioContext();
    void ctx.resume();
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    ctx.createMediaStreamSource(stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    const poll = () => {
      an.getFloatTimeDomainData(buf);
      let s = 0;
      for (const v of buf) s += v * v;
      if (Math.sqrt(s / buf.length) > 0.02) {
        // The analyser's block ends now: the onset is up to one block earlier.
        m.voice ??= performance.now() - (an.fftSize / ctx.sampleRate) * 1000;
        return;
      }
      setTimeout(poll, 2);
    };
    poll();
    return stream;
  };
  const f = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/voice/follow")) stamp("tokenCall");
    const res = await f(input, init);
    if (url.includes("/api/voice/follow")) stamp("tokenDone");
    return res;
  };
  const WS = window.WebSocket;
  window.WebSocket = class extends WS {
    constructor(url: string | URL, p?: string | string[]) {
      super(url, p);
      if (String(url).includes("speech-to-text")) {
        stamp("wsNew");
        this.addEventListener("open", () => stamp("wsOpen"));
        this.addEventListener("message", (e) => {
          const t = String(e.data);
          if (t.includes('"session_started"')) stamp("started");
          if (t.includes("_transcript")) stamp("firstPartial");
          // Every message as it came (replayed offline: scripts/replay-voice-follow.ts).
          m.partials.push([performance.now(), t]);
        });
      }
    }
  } as typeof WebSocket;
  // The cursor: the active sentence (li[aria-current=step]) and its lit word (data-word=now).
  let last = "";
  const tick = () => {
    const li = document.querySelector('li[aria-current="step"]');
    if (li) {
      const s = [...(li.parentElement?.querySelectorAll(":scope > li") ?? [])].indexOf(li);
      const words = [...li.querySelectorAll("[data-word]")];
      const now = words.findIndex((x) => x.getAttribute("data-word") === "now");
      const key = `${s}:${now}`;
      if (key !== last) {
        last = key;
        m.cursor.push([performance.now(), s, now]);
      }
    } else if (last && !last.startsWith("done")) {
      last = "done";
      m.cursor.push([performance.now(), 99, -1]);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}


const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN;
};
const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN;
};
const r0 = (x: number) => (Number.isFinite(x) ? String(Math.round(x)) : "–");

interface Result {
  /** Highlight on sentence i+1 − the reader starting it (i < n−1). */
  fromStart: number[];
  /** Highlight off sentence i − the reader finishing it (every i, the last one: "all read"). */
  fromEnd: number[];
  /** Sentence changes before the reader finished the sentence (beyond the tolerance). */
  early: number;
  /** Sentence changes that never came. */
  missed: number;
  /** Words lit before they were said (a piece after a pause lit before the reader resumed). */
  earlyWords: number;
  /** The highlight reaching a pause's or a sentence's last word − the reader saying it. */
  wordLag: number[];
}

async function run(page: Page, base: string, routeMs: number, key: string, tl: Timeline, label: string): Promise<Result> {
  await page.route("**/api/voice/follow", async (route) => {
    // --ws: a local fake transcriber instead (npm run fake-el), no token needed.
    const token = fakeWs ? "fake" : await mint(key);
    await new Promise((r) => setTimeout(r, routeMs));
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ token, wsUrl: fakeWs ?? WS_URL }) });
  });
  await page.goto(`${base}/design?vy=account-voice-none`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  // A click before hydration does nothing: until it takes.
  const consent = page.getByRole("checkbox", { name: /Jag godkänner att mitt röstavtryck sparas/ });
  for (let i = 0; (await consent.getAttribute("aria-checked")) !== "true"; i++) {
    if (i > 60) throw new Error("consent never took");
    await consent.click();
    await page.waitForTimeout(500);
  }
  await page.waitForTimeout(Number(arg("settle-ms", "1500")));
  await page.getByRole("button", { name: "Spela in min röst" }).click();
  // Until all is read, or the reader is done and a little more.
  await page
    .waitForFunction(() => (window as unknown as { __m: { cursor: [number, number][] } }).__m.cursor.some((c) => c[1] === 99), null, { timeout: tl.lengthMs + 6000 })
    .catch(() => null);
  const m = (await page.evaluate(() => (window as unknown as { __m: unknown }).__m)) as Record<string, number> & { cursor: [number, number, number][]; partials: [number, string][] };
  await page.unroute("**/api/voice/follow");
  const at = (ms: number) => m.voice + ms; // timeline → page clock
  /** The first time the highlight was at sentence > s, or at s on word ≥ w. */
  const reached = (s: number, w: number) => m.cursor.find(([, cs, cw]) => cs > s || (cs === s && cw >= w))?.[0] ?? NaN;
  const n = tl.sentences.length;
  const res: Result = { fromStart: [], fromEnd: [], early: 0, missed: 0, earlyWords: 0, wordLag: [] };
  const lines: string[] = [];
  tl.sentences.forEach((sen, i) => {
    const off = reached(i + 1, -1);
    if (Number.isNaN(off)) res.missed++;
    const fromEnd = off - at(sen.end);
    res.fromEnd.push(fromEnd);
    const isEarly = fromEnd < -TOLERANCE_MS;
    if (isEarly) res.early++;
    const fromStart = i < n - 1 ? off - at(tl.sentences[i + 1].start) : NaN;
    if (i < n - 1) res.fromStart.push(fromStart);
    for (const [k, p] of sen.pieces.entries()) {
      // Reached by the word cursor, or by the sentence moving on (no word cursor): whichever first.
      const lit = reached(i, p.last);
      res.wordLag.push(lit - at(p.end));
      if (k > 0) {
        const first = m.cursor.find(([, cs, cw]) => cs === i && cw >= p.first)?.[0];
        if (first !== undefined && first < at(p.start) - TOLERANCE_MS) res.earlyWords++;
      }
    }
    lines.push(`s${i + 1}→ ${i < n - 1 ? `+${r0(fromStart)} from next start, ` : ""}${r0(fromEnd)} from end${isEarly ? " EARLY" : ""}${Number.isNaN(off) ? " MISSED" : ""}`);
  });
  console.log(`  ${lines.join(" | ")}`);
  const firstWord = m.cursor.find(([, s, w]) => s === 0 && w >= 0)?.[0];
  console.log(
    `  word lag at pieces: ${res.wordLag.map(r0).join(", ")}; early words ${res.earlyWords}; voice→first word lit ${firstWord === undefined ? "– (no word cursor)" : r0(firstWord - m.voice)}; first transcript ${r0(m.firstPartial - m.voice)} ms after voice`,
  );
  if (process.env.MEASURE_VERBOSE) for (const [t, s, w] of m.cursor) console.log(`    cursor ${r0(t - m.voice)} ms: s${s === 99 ? "done" : s + 1} w${w}`);
  // --dump dir: the run's messages and timeline, for scripts/replay-voice-follow.ts.
  const dump = process.argv.includes("--dump") ? arg("dump") : null;
  if (dump) {
    mkdirSync(dump, { recursive: true });
    const events = m.partials.map(([t, raw]) => [Math.round(t - m.voice), raw]);
    writeFileSync(`${dump}/${label}-${Date.now()}.json`, JSON.stringify({ label, timeline: tl, events, cursor: m.cursor.map(([t, s, w]) => [Math.round(t - m.voice), s, w]) }));
  }
  return res;
}

function summarise(label: string, rs: Result[]) {
  const all = (k: "fromStart" | "fromEnd" | "wordLag") => rs.flatMap((r) => r[k]).filter((x) => Number.isFinite(x));
  const sum = (k: "early" | "missed" | "earlyWords") => rs.reduce((n, r) => n + r[k], 0);
  const fs = all("fromStart");
  const fe = all("fromEnd");
  const wl = all("wordLag");
  console.log(
    `${label} (${rs.length} runs): next sentence lit +${r0(median(fs))} ms median, +${r0(Math.max(...fs))} max from its start; ` +
      `${r0(median(fe))} median / ${r0(Math.max(...fe))} max from the end of the one before; ` +
      `EARLY ${sum("early")}, missed ${sum("missed")}, early words ${sum("earlyWords")}; word lag ${r0(median(wl))} median, p90 ${r0(pct(wl, 0.9))}`,
  );
}

async function main() {
  const key = process.env.ELEVENLABS_API_KEY ?? "";
  if (!key && !fakeWs) throw new Error("ELEVENLABS_API_KEY is not set");
  const base = arg("url", "http://127.0.0.1:3200");
  const runs = Number(arg("runs", "2"));
  const routeMs = Number(arg("route-ms", "400"));
  const names = arg("scenarios", SCENARIOS.map((s) => s.name).join(",")).split(",");
  const sentences = (["s1", "s2", "s3", "s4"] as const).map((k) => svAccount.voice[k]);
  const everything: Result[] = [];
  for (const sc of SCENARIOS.filter((s) => names.includes(s.name))) {
    const wav = `${process.env.TMPDIR ?? "/tmp"}/voice-follow-${sc.name}.wav`;
    const tl = buildReader(sc, sentences, wav);
    console.log(`\n${sc.name}: ${(tl.lengthMs / 1000).toFixed(1)} s, sentences ${tl.sentences.map((s) => `${r0(s.start)}–${r0(s.end)}`).join(", ")}`);
    const browser = await chromium.launch({
      channel: process.env.MEASURE_CHANNEL ?? "chrome",
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required", `--use-file-for-fake-audio-capture=${wav}%noloop`],
    });
    const results: Result[] = [];
    try {
      for (let i = 0; i < runs; i++) {
        const ctx = await browser.newContext({ locale: "sv-SE", permissions: ["microphone"] });
        // tsx (esbuild) wraps named functions in __name(): give the page one.
        await ctx.addInitScript({ content: `var __name = (f) => f; (${probe.toString()})();` });
        const page = await ctx.newPage();
        console.log(` run ${i + 1}/${runs}`);
        results.push(await run(page, base, routeMs, key, tl, sc.name));
        await ctx.close();
      }
    } finally {
      await browser.close();
    }
    summarise(sc.name, results);
    everything.push(...results);
  }
  console.log("");
  summarise("ALL", everything);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
