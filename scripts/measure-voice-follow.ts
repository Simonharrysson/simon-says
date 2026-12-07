/**
 * Konto → "Din röst": how fast do the words light up when someone reads them aloud? A recording is
 * played into the page as its microphone (Chrome's fake capture device), and the page is timed from
 * the outside: when "Spela in min röst" was pressed, when the voice starts, when each word lights up.
 * No product instrumentation, so the same script measures any commit.
 *
 * It drives the design gallery's Recorder (/design?vy=account-voice-none: the real component, no
 * database needed) under `next dev`. /api/voice/follow is answered here: a real single-use
 * ElevenLabs token minted by this script (the same mint as the route), after a delay that stands in
 * for the route's own work (sign-in check, rate limits, the spend booking): `--route-ms`. So the
 * transcript is the real one, and only the route's latency is simulated.
 *
 *   say -v Alva -r 170 -o enrol.wav --data-format=LEI16@16000 -f sentences.txt   (sentences s1–s4)
 *   (word timings: ElevenLabs batch speech-to-text with word timestamps → words.json)
 *   ELEVENLABS_API_KEY=… npx tsx scripts/measure-voice-follow.ts --wav enrol.wav --words words.json \
 *     [--url http://127.0.0.1:3200] [--runs 3] [--route-ms 400]
 *
 * Costs: one ~25 s realtime session per run (about $0.002 each). Prints, per run, the time from the
 * press to the first lit word and from the first spoken word to it, the lag of every word (lit −
 * spoken end, median and p90), and the stages (token, socket, session_started, first partial).
 */
import { readFileSync } from "node:fs";
import { chromium, type Page } from "playwright-core";
import svAccount from "../lib/i18n/messages/sv/account.json";
import { splitWords } from "../lib/voice/follow";

const FOLLOW_MAX_SECONDS = 35;
const fakeWs = process.argv.includes("--ws") ? process.argv[process.argv.indexOf("--ws") + 1] : null;
const WS_URL =
  "wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v3_live&multilang_mode=true&audio_format=pcm_16000&commit_strategy=vad";

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i !== -1 && process.argv[i + 1]) return process.argv[i + 1];
  if (fallback === undefined) throw new Error(`--${name} is required`);
  return fallback;
}

interface Word {
  text: string;
  start: number;
  end: number;
}

/** The spoken words, one per word on screen: a number said as two words ("nine thirty") but heard as one ("9:30") is split in two. */
function spokenTimes(words: Word[], sentences: string[]): Word[][] {
  const out: Word[][] = [];
  let k = 0;
  for (const s of sentences) {
    const screen = splitWords(s);
    const mine: Word[] = [];
    while (mine.length < screen.length && k < words.length) {
      const w = words[k++];
      const ends = /[.?!]$/.test(w.text);
      if (/^\d+:\d+$/.test(w.text.replace(/[.,]$/, "")) && mine.length + 2 <= screen.length) {
        const mid = (w.start + w.end) / 2;
        mine.push({ text: w.text, start: w.start, end: mid }, { text: w.text, start: mid, end: w.end });
      } else mine.push(w);
      if (ends) break;
    }
    if (mine.length !== screen.length) throw new Error(`words.json does not line up with "${s}" (${mine.length} vs ${screen.length})`);
    out.push(mine);
  }
  return out;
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
          if (t.includes("_transcript")) {
            stamp("firstPartial");
            try {
              m.partials.push([performance.now(), (JSON.parse(t) as { text: string }).text]);
            } catch {
              /* not ours */
            }
          }
        });
      }
    }
  } as typeof WebSocket;
  // The cursor: the active sentence (li[aria-current=step]) and its lit word (data-word=now).
  let last = "";
  const tick = () => {
    const li = document.querySelector('li[aria-current="step"]');
    if (li) {
      const s = [...(li.parentElement?.children ?? [])].indexOf(li);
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

async function run(page: Page, base: string, routeMs: number, key: string, spoken: Word[][], firstStart: number, sentences: string[]) {
  await page.route("**/api/voice/follow", async (route) => {
    const t = Date.now();
    // --ws: a local fake transcriber instead (npm run fake-el), no token needed.
    const token = fakeWs ? "fake" : await mint(key);
    await new Promise((r) => setTimeout(r, Math.max(0, routeMs - 0)));
    process.stdout.write(`  (mint ${Date.now() - t - routeMs} ms + route ${routeMs} ms)\n`);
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
  // Settle: whatever the page does once consent is given has time to finish, as a person reading the text would give it.
  await page.waitForTimeout(Number(arg("settle-ms", "1500")));
  await page.getByRole("button", { name: "Spela in min röst" }).click();
  await page.waitForFunction(() => (window as unknown as { __m: { cursor: [number, number][] } }).__m.cursor.some((c) => c[1] === 99), null, { timeout: 45_000 }).catch(() => null);
  const m = (await page.evaluate(() => (window as unknown as { __m: unknown }).__m)) as Record<string, number> & { cursor: [number, number, number][]; partials: [number, string][] };
  await page.unroute("**/api/voice/follow");
  const voice = m.voice;
  // Each word's first lit time: the cursor at it or past it (a later word of the sentence, or a later sentence).
  const lit = spoken.map((ws) => ws.map(() => NaN));
  for (const [t, s, w] of m.cursor) {
    for (let si = 0; si < spoken.length; si++) {
      for (let wi = 0; wi < spoken[si].length; wi++) {
        if (!Number.isNaN(lit[si][wi])) continue;
        if (si < s || (si === s && w >= wi)) lit[si][wi] = t;
      }
    }
  }
  const lags: number[] = [];
  let first: number | null = null;
  spoken.forEach((ws, si) =>
    ws.forEach((wd, wi) => {
      const said = voice + (wd.end - firstStart) * 1000;
      if (!Number.isNaN(lit[si][wi])) lags.push(lit[si][wi] - said);
    }),
  );
  const firstLit = m.cursor.find(([, s, w]) => s !== 99 && w >= 0);
  if (firstLit) first = firstLit[0];
  const rel = (k: string) => (m[k] === undefined ? "–" : `${Math.round(m[k] - m.click)}`);
  const firstWordIdx = firstLit ? firstLit[2] : -1;
  const r = {
    pressToFirstLit: first === null ? NaN : first - m.click,
    voiceToFirstLit: first === null ? NaN : first - voice,
    firstLitWord: firstWordIdx,
    medianLag: median(lags),
    p90Lag: pct(lags, 0.9),
    words: lags.length,
  };
  console.log(
    `  press→first lit ${Math.round(r.pressToFirstLit)} ms (word ${r.firstLitWord}), voice→first lit ${Math.round(r.voiceToFirstLit)} ms, word lag median ${Math.round(r.medianLag)} ms, p90 ${Math.round(r.p90Lag)} ms (${r.words} words)`,
  );
  console.log(
    `  stages from press: mic ${rel("gumDone")}, voice ${rel("voice")}, token ${rel("tokenCall")}→${rel("tokenDone")}, ws ${rel("wsNew")}→open ${rel("wsOpen")}, started ${rel("started")}, first partial ${rel("firstPartial")} "${(m.partials[0]?.[1] ?? "").slice(0, 40)}"`,
  );
  if (process.env.MEASURE_VERBOSE) {
    // Per sentence: each word's lag; and when the transcript changed.
    spoken.forEach((ws, si) => console.log(`  s${si + 1}: ${ws.map((wd, wi) => `${splitWords(sentences[si])[wi]} ${Math.round(lit[si][wi] - (voice + (wd.end - firstStart) * 1000))}`).join(", ")}`));
    for (const [t, text] of m.partials) console.log(`    ${Math.round(t - voice)} ms: ${text}`);
  }
  return r;
}

async function main() {
  const key = process.env.ELEVENLABS_API_KEY ?? "";
  if (!key && !fakeWs) throw new Error("ELEVENLABS_API_KEY is not set");
  const wav = arg("wav");
  const words = JSON.parse(readFileSync(arg("words"), "utf8")) as Word[];
  const base = arg("url", "http://127.0.0.1:3200");
  const runs = Number(arg("runs", "3"));
  const routeMs = Number(arg("route-ms", "400"));
  const sentences = (["s1", "s2", "s3", "s4"] as const).map((k) => svAccount.voice[k]);
  const spoken = spokenTimes(words, sentences);
  const firstStart = spoken[0][0].start;
  const browser = await chromium.launch({
    channel: process.env.MEASURE_CHANNEL ?? "chrome",
    args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required", `--use-file-for-fake-audio-capture=${wav}%noloop`],
  });
  const results: Awaited<ReturnType<typeof run>>[] = [];
  try {
    for (let i = 0; i < runs; i++) {
      const ctx = await browser.newContext({ locale: "sv-SE", permissions: ["microphone"] });
      // tsx (esbuild) wraps named functions in __name(): give the page one.
      await ctx.addInitScript({ content: `var __name = (f) => f; (${probe.toString()})();` });
      const page = await ctx.newPage();
      console.log(`run ${i + 1}/${runs}`);
      results.push(await run(page, base, routeMs, key, spoken, firstStart, sentences));
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  const col = (k: keyof (typeof results)[number]) => Math.round(median(results.map((r) => r[k] as number)));
  console.log(`\nmedian of ${runs}: press→first lit ${col("pressToFirstLit")} ms, voice→first lit ${col("voiceToFirstLit")} ms, word lag median ${col("medianLag")} ms, p90 ${col("p90Lag")} ms`);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
