import { OAuth2Client } from "google-auth-library";
import { getGoogleClientId } from "@/lib/server-config";
import { hmacHex, randomToken, safeEqualHex } from "./crypto";

// Google Identity Services ID-token verification. The official
// google-auth-library checks the RS256 signature against Google's rotating
// certificates, `iss` (accounts.google.com), `aud` (our client id) and
// `exp`. Profile fields are taken ONLY from the verified token — never from
// anything the browser sends alongside it.

export interface GoogleIdentityClaims {
  sub: string;
  email: string;
  emailVerified: boolean;
  hostedDomain: string | null;
  givenName: string | null;
  familyName: string | null;
  nonce: string | null;
}

export interface GoogleTokenVerifier {
  /** Throws on any invalid token. */
  verify(idToken: string): Promise<GoogleIdentityClaims>;
}

const VALID_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);

export class GoogleAuthLibraryVerifier implements GoogleTokenVerifier {
  private client: OAuth2Client | null = null;

  async verify(idToken: string): Promise<GoogleIdentityClaims> {
    const clientId = getGoogleClientId();
    if (!clientId) throw new Error("GOOGLE_CLIENT_ID is not configured");
    this.client ??= new OAuth2Client(clientId);
    const ticket = await this.client.verifyIdToken({ idToken, audience: clientId });
    const p = ticket.getPayload();
    if (!p) throw new Error("Empty Google token payload");
    // Defence in depth — the library already enforces these.
    if (!p.iss || !VALID_ISSUERS.has(p.iss)) throw new Error("Unexpected Google issuer");
    if (p.aud !== clientId) throw new Error("Unexpected Google audience");
    if (!p.exp || p.exp * 1000 < Date.now()) throw new Error("Expired Google token");
    if (!p.sub || !p.email) throw new Error("Google token missing sub/email");
    return {
      sub: p.sub,
      email: p.email,
      emailVerified: p.email_verified === true,
      hostedDomain: p.hd ?? null,
      givenName: p.given_name ?? null,
      familyName: p.family_name ?? null,
      nonce: typeof p.nonce === "string" ? p.nonce : null,
    };
  }
}

// ─── Nonce binding ──────────────────────────────────────────────────────
//
// The browser fetches { nonce, nonceToken } and passes `nonce` to Google
// Identity Services; Google embeds it in the ID token. The API accepts the
// credential only with a matching, unexpired, HMAC-signed nonceToken, and
// each nonce is accepted once (persistent rate-limit bucket). This binds
// the ID token to a sign-in this site initiated — the GIS popup/callback
// flow's equivalent of CSRF protection — and blocks token replay.

export const GOOGLE_NONCE_TTL_MS = 10 * 60_000;

export function issueGoogleNonce(secret: string, now: Date): { nonce: string; nonceToken: string } {
  const nonce = randomToken(24);
  const exp = now.getTime() + GOOGLE_NONCE_TTL_MS;
  const sig = hmacHex(secret, `gnonce:v1:${nonce}:${exp}`);
  return { nonce, nonceToken: `${nonce}.${exp}.${sig}` };
}

/** Returns the nonce if the token is authentic and unexpired, else null. */
export function readGoogleNonceToken(secret: string, nonceToken: string, now: Date): string | null {
  const parts = nonceToken.split(".");
  if (parts.length !== 3) return null;
  const [nonce, expRaw, sig] = parts as [string, string, string];
  const exp = Number(expRaw);
  if (!nonce || !Number.isFinite(exp) || exp < now.getTime()) return null;
  const expected = hmacHex(secret, `gnonce:v1:${nonce}:${exp}`);
  return safeEqualHex(expected, sig) ? nonce : null;
}
