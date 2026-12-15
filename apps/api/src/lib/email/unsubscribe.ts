import { hmacHex, safeEqualHex } from "@/lib/account/crypto";

// Signed unsubscribe tokens for nonessential onboarding email. The token
// authorises exactly one action — opting this user out of onboarding mail —
// so it carries no expiry (links in old emails must keep working).
// Format: base64url(userId) "." 128-bit HMAC (hex).

const LABEL = "unsub:v1:onboarding";

export function createUnsubscribeToken(secret: string, userId: string): string {
  const id = Buffer.from(userId, "utf8").toString("base64url");
  const sig = hmacHex(secret, `${LABEL}:${userId}`).slice(0, 32);
  return `${id}.${sig}`;
}

export function readUnsubscribeToken(secret: string, token: string): string | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  let userId: string;
  try {
    userId = Buffer.from(token.slice(0, dot), "base64url").toString("utf8");
  } catch {
    return null;
  }
  if (!/^[a-z0-9]{10,64}$/i.test(userId)) return null;
  const expected = hmacHex(secret, `${LABEL}:${userId}`).slice(0, 32);
  return safeEqualHex(expected, token.slice(dot + 1)) ? userId : null;
}

/** Visible footer link → confirmation page (GET is safe for scanners: the
 *  page only renders a button; the opt-out happens on POST). */
export function unsubscribePageUrl(appUrl: string, token: string): string {
  return `${appUrl}/unsubscribe?token=${encodeURIComponent(token)}`;
}

/** RFC 8058 one-click endpoint, used by mailbox providers via POST only. */
export function oneClickUnsubscribeUrl(apiUrl: string, token: string): string {
  return `${apiUrl}/api/email/unsubscribe?token=${encodeURIComponent(token)}`;
}
