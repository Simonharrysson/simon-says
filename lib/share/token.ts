import { createHash, randomBytes } from "node:crypto";

// The read-only share link's token (0092): 32 bytes from the CSPRNG (256 bits), base64url, so
// exactly 43 characters of [A-Za-z0-9_-]. Only its sha256 is looked up; the database never sees
// the token in the clear.

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function newShareToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Is this the shape of a share token? (Checked before any hashing or lookup.) */
export function isShareToken(token: unknown): token is string {
  return typeof token === "string" && TOKEN.test(token);
}

/** The token's sha256, hex: what the table stores and is looked up by. */
export function hashShareToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** The public page's path for a token. */
export const sharePath = (token: string) => `/p/${token}`;
