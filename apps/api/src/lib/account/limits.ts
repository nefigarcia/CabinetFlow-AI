import { hashIdentifier } from "./crypto";
import { tooManyRequests } from "./errors";
import type { AccountDeps } from "./deps";

// Persistent rate-limit policy for account endpoints. Keys embed an HMAC of
// the IP / normalized email — raw values never reach the database.

export const LIMITS = {
  registerPerIp: { limit: 10, windowSeconds: 3600 },
  registerPerEmail: { limit: 5, windowSeconds: 3600 },
  verifyPerIp: { limit: 40, windowSeconds: 3600 },
  verifyPerEmail: { limit: 15, windowSeconds: 3600 },
  resendPerIp: { limit: 20, windowSeconds: 3600 },
  resendPerEmail: { limit: 6, windowSeconds: 3600 },
  loginPerIp: { limit: 30, windowSeconds: 600 },
  loginPerEmail: { limit: 10, windowSeconds: 600 },
  googlePerIp: { limit: 30, windowSeconds: 600 },
  forgotPerIp: { limit: 10, windowSeconds: 3600 },
  forgotPerEmail: { limit: 3, windowSeconds: 3600 },
  resetPerIp: { limit: 20, windowSeconds: 3600 },
  accountCodePerUser: { limit: 5, windowSeconds: 3600 },
  accountVerifyPerUser: { limit: 15, windowSeconds: 3600 },
} as const;

export type LimitName = keyof typeof LIMITS;

/** Counts a hit; returns false (without throwing) when over the limit. */
export async function checkLimit(
  deps: Pick<AccountDeps, "limiter" | "secret" | "now">,
  name: LimitName,
  identifier: string,
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const { limit, windowSeconds } = LIMITS[name];
  const key = `${name}:${hashIdentifier(deps.secret, identifier)}`;
  return deps.limiter.hit(key, limit, windowSeconds, deps.now());
}

/** Counts a hit and throws 429 when over the limit. */
export async function enforceLimit(
  deps: Pick<AccountDeps, "limiter" | "secret" | "now">,
  name: LimitName,
  identifier: string,
): Promise<void> {
  const r = await checkLimit(deps, name, identifier);
  if (!r.allowed) throw tooManyRequests(r.retryAfterSeconds);
}
