import "server-only";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { getEnv } from "@/lib/env";

// The share link's re-copy (0092): AES-256-GCM under a key of its own, derived from TOKEN_ENC_KEY
// with HKDF (label "simon-says share link v1"), so it never shares a key with the Google tokens,
// and bound to its meeting (the meeting id is the associated data): a sealed token moved to another
// meeting's row does not open. Blob: "v1:" + base64(iv[12] | tag[16] | ciphertext). No row was ever
// written with another format (0092 ships with this), so there is nothing older to read.

const VERSION = "v1:";
const key = (secret: Buffer) => Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), "simon-says share link v1", 32));

export function sealToken(token: string, meetingId: string, secret: Buffer = getEnv().TOKEN_ENC_KEY): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(secret), iv);
  cipher.setAAD(Buffer.from(meetingId, "utf8"));
  const ct = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return VERSION + Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64");
}

/** The token, or null when the blob doesn't open (another key, another meeting, damaged). */
export function openToken(blob: string, meetingId: string, secret: Buffer = getEnv().TOKEN_ENC_KEY): string | null {
  try {
    if (!blob.startsWith(VERSION)) return null;
    const bytes = Buffer.from(blob.slice(VERSION.length), "base64");
    if (bytes.length < 28) return null;
    const decipher = createDecipheriv("aes-256-gcm", key(secret), bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(meetingId, "utf8"));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
