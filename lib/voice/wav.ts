// The one audio format the enrolment and "Testa" accept: WAV, 16 kHz, mono, 16-bit PCM. The browser
// decodes its own recording (WebM/Opus, or MP4 in Safari) and sends this, so the server needs no
// codec for them. Pure: the browser encodes with it, the server parses with it (wav.test.ts).

export const WAV_RATE = 16_000;
const HEADER = 44;

/** Mono float PCM (−1..1) at 16 kHz → a WAV file. */
export function encodeWav(pcm: Float32Array): Uint8Array {
  const out = new Uint8Array(HEADER + pcm.length * 2);
  const v = new DataView(out.buffer);
  const ascii = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  ascii(0, "RIFF");
  v.setUint32(4, 36 + pcm.length * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, WAV_RATE, true);
  v.setUint32(28, WAV_RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  ascii(36, "data");
  v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) {
    const s = Math.max(-1, Math.min(1, pcm[i]));
    v.setInt16(HEADER + i * 2, Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), true);
  }
  return out;
}

/**
 * A WAV file → mono float PCM, or null unless it is exactly 16 kHz, mono, 16-bit PCM (chunks other
 * than fmt and data are skipped). Never trusts a size field past the bytes it has.
 */
export function parseWav(bytes: Uint8Array): Float32Array | null {
  if (bytes.byteLength < HEADER) return null;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let fmtOk = false;
  let at = 12;
  while (at + 8 <= bytes.byteLength) {
    const id = tag(at);
    const size = v.getUint32(at + 4, true);
    const body = at + 8;
    if (id === "fmt ") {
      if (size < 16 || body + 16 > bytes.byteLength) return null;
      fmtOk = v.getUint16(body, true) === 1 && v.getUint16(body + 2, true) === 1 && v.getUint32(body + 4, true) === WAV_RATE && v.getUint16(body + 14, true) === 16;
      if (!fmtOk) return null;
    } else if (id === "data") {
      if (!fmtOk) return null;
      const n = Math.floor(Math.min(size, bytes.byteLength - body) / 2);
      const pcm = new Float32Array(n);
      for (let i = 0; i < n; i++) pcm[i] = v.getInt16(body + i * 2, true) / 0x8000;
      return pcm;
    }
    at = body + size + (size % 2);
  }
  return null;
}
