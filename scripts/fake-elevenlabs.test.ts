// LiveStream against the fake ElevenLabs server over a real WebSocket (Node's built-in client).
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SegmentIn } from "@/lib/segments/types";
import { LiveStream, type AudioSource, type SocketLike } from "@/lib/audio/stream";
import sv from "@/lib/i18n/messages/sv/account.json";
import { pcm16ToBase64 } from "@/lib/audio/resample";
import { followHeard, initialFollow, makeScript } from "@/lib/voice/follow";
import { FOLLOW_WORD_S, startFakeElevenLabs, type FakeServer } from "./fake-elevenlabs";

class PushAudio implements AudioSource {
  onChunk: ((pcm: Int16Array) => void) | null = null;
  async start(onChunk: (pcm: Int16Array) => void) {
    this.onChunk = onChunk;
  }
  stop() {
    this.onChunk = null;
  }
  push(chunks: number) {
    for (let i = 0; i < chunks; i++) this.onChunk?.(new Int16Array(1600).fill(i % 2 ? 1000 : -1000));
  }
}

const waitFor = async (cond: () => boolean, ms = 5000) => {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

let fake: FakeServer | null = null;
afterEach(async () => {
  await fake?.close();
  fake = null;
});

describe("LiveStream ↔ fake ElevenLabs", () => {
  it("streams, survives a dropped socket and posts every diarized run with its own session id", { timeout: 20_000 }, async () => {
    fake = await startFakeElevenLabs({ port: 0, segmentSeconds: 2, log: () => {} });
    const posted: SegmentIn[] = [];
    const tokenBodies: unknown[] = [];
    let n = 0;
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const path = url.split("/").at(-1);
      if (path === "token") {
        tokenBodies.push(JSON.parse(String(init?.body)));
        n++;
        return Response.json({ token: `fake-${n}`, wsUrl: `${fake!.url}?model_id=scribe_v3_live&audio_format=pcm_16000&diarize=true`, sessionId: `s${n}` });
      }
      if (path === "segments") {
        posted.push(...JSON.parse(String(init?.body)).segments);
        return Response.json({ stored: 1, received: 1 });
      }
      return Response.json({ warn: false, stop: false });
    });
    const audio = new PushAudio();
    const partials: string[] = [];
    const stream = new LiveStream({
      meetingId: "m",
      audio,
      fetch: fetchFn as unknown as typeof fetch,
      createSocket: (u) => new WebSocket(u) as unknown as SocketLike,
      shortSessionMs: 0,
    });
    stream.on("partial", (t) => partials.push(t));
    const seen: SegmentIn[] = [];
    stream.on("runs", (r) => seen.push(...r));
    await stream.start();
    await waitFor(() => stream.state.state === "live");

    audio.push(25); // 2.5 s → one segment
    await waitFor(() => seen.some((r) => r.elSessionId === "s1"));

    fake.dropAll();
    await waitFor(() => stream.state.state === "reconnecting");
    audio.push(25); // held in the browser during the gap
    await waitFor(() => stream.state.state === "live");
    await waitFor(() => seen.some((r) => r.elSessionId === "s2")); // the held audio made a segment on session 2

    await stream.stop();
    expect(tokenBodies).toEqual([{}, { closingSessionId: "s1" }]);
    expect(fake.sessions()).toBe(2);
    expect(partials.length).toBeGreaterThan(0);
    const bySession = new Set(posted.map((s) => s.elSessionId));
    expect(bySession).toEqual(new Set(["s1", "s2"]));
    expect(posted[0]).toMatchObject({ elSessionId: "s1", segmentIndex: 0, runIndex: 0, speaker: "speaker_0" });
    // Session 2 restarts segment indexes, keyed by its own session id.
    expect(posted.find((s) => s.elSessionId === "s2")).toMatchObject({ segmentIndex: 0 });
    expect(stream.pending).toBe(0);
  });

  it("fatal(): a quota error stops the stream with error 'limit' (C5)", { timeout: 10_000 }, async () => {
    fake = await startFakeElevenLabs({ port: 0, log: () => {} });
    const fetchFn = vi.fn(async (url: string) => {
      const path = url.split("/").at(-1);
      if (path === "token") return Response.json({ token: "fake-1", wsUrl: `${fake!.url}?model_id=scribe_v3_live&diarize=true&audio_format=pcm_16000`, sessionId: "s1" });
      return Response.json({ warn: false, stop: false });
    });
    const stream = new LiveStream({
      meetingId: "m",
      audio: new PushAudio(),
      fetch: fetchFn as unknown as typeof fetch,
      createSocket: (u) => new WebSocket(u) as unknown as SocketLike,
    });
    await stream.start();
    await waitFor(() => stream.state.state === "live");
    fake.fatal("quota_exceeded");
    await waitFor(() => stream.state.state === "error");
    expect(stream.state).toMatchObject({ error: "limit", refusal: "el_service" });
    await stream.stop();
  });

  it("refuses a connection without a token or with the wrong format", async () => {
    fake = await startFakeElevenLabs({ port: 0, log: () => {} });
    const msgs: string[] = [];
    const ws = new WebSocket(`${fake.url}?model_id=scribe_v3_live&audio_format=mp3&token=x`);
    ws.onmessage = (e) => msgs.push(String(e.data));
    await new Promise((r) => (ws.onclose = r));
    expect(JSON.parse(msgs[0])).toMatchObject({ message_type: "input_error" });
  });

  it("a follow session (Din röst, no diarize) hears the sentences word by word, and they can be followed", { timeout: 10_000 }, async () => {
    fake = await startFakeElevenLabs({ port: 0, log: () => {} });
    const ws = new WebSocket(`${fake.url}?model_id=scribe_v3_live&multilang_mode=true&audio_format=pcm_16000&commit_strategy=vad&token=fake-1`);
    const partials: string[] = [];
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as { message_type: string; text?: string };
      if (m.message_type === "committed_transcript" || m.message_type === "diarized_transcript") throw new Error("a follow session never commits");
      if (m.message_type === "partial_transcript") partials.push(m.text ?? "");
    };
    await new Promise((r) => (ws.onopen = r));
    const block = JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: pcm16ToBase64(new Int16Array(1600)), commit: false, sample_rate: 16_000 });
    const s = sv.voice;
    const words = [s.s1, s.s2, s.s3, s.s4].join(" ").split(" ").length;
    // Enough audio for the four enrolment sentences.
    for (let i = 0; i < Math.ceil((words * FOLLOW_WORD_S) / 0.1) + 1; i++) ws.send(block);
    await waitFor(() => partials.at(-1)?.endsWith(s.s4) ?? false);
    ws.close();
    expect(partials[0]).toBe("Simon");
    let st = initialFollow();
    const script = makeScript([s.s1, s.s2, s.s3, s.s4]);
    for (const p of partials) st = followHeard(st, script, p);
    // Read straight through: each sentence takes over from the one before; the last waits for a pause.
    expect(st).toMatchObject({ sentence: 3, ready: true, last: true });
  });

  it("a follow session with a pinned language (or no multilang) is refused, so following can't regress silently", async () => {
    fake = await startFakeElevenLabs({ port: 0, log: () => {} });
    for (const q of ["language_code=sv", "language_code=en&multilang_mode=true", ""]) {
      const ws = new WebSocket(`${fake.url}?model_id=scribe_v3_live&${q}&audio_format=pcm_16000&commit_strategy=vad&token=fake-1`);
      const msgs: { message_type: string }[] = [];
      ws.onmessage = (e) => msgs.push(JSON.parse(String(e.data)));
      const code = await new Promise<number>((r) => (ws.onclose = (e) => r(e.code)));
      expect(code, q).toBe(1008);
      expect(msgs.map((x) => x.message_type), q).toEqual(["input_error"]);
    }
  });
});
