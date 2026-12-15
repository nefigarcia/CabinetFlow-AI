import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

// Cryptographic primitives for account flows. Server-only (node:crypto).

/** URL-safe random token. 32 bytes = 256 bits of entropy. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** Uniformly distributed numeric code from a CSPRNG (no modulo bias). */
export function generateNumericCode(length = 6): string {
  return randomInt(0, 10 ** length).toString().padStart(length, "0");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function hmacHex(secret: string, value: string): string {
  return createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

/** Constant-time comparison of two hex digests. */
export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const ab = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  if (ab.length !== bb.length || ab.length === 0) return false;
  return timingSafeEqual(ab, bb);
}

/** Constant-time comparison of arbitrary strings (e.g. bearer secrets). */
export function safeEqualString(a: string, b: string): boolean {
  const ah = createHash("sha256").update(a).digest();
  const bh = createHash("sha256").update(b).digest();
  return timingSafeEqual(ah, bh) && a.length === b.length;
}

/** Keyed hash of a verification code, bound to its subject (pending
 *  registration or user) and purpose so a code can't be replayed elsewhere. */
export function hashVerificationCode(
  secret: string,
  purpose: string,
  subjectId: string,
  code: string,
): string {
  return hmacHex(secret, `verify:v1:${purpose}:${subjectId}:${code}`);
}

/** Non-reversible identifier for rate-limit keys (never store raw IP/email). */
export function hashIdentifier(secret: string, value: string): string {
  return hmacHex(secret, `ratelimit:v1:${value}`).slice(0, 40);
}
