import type { NextRequest } from "next/server";
import type { AuthResponse, AuthUser, UserRole } from "@woodcraft/shared";
import { hashToken, signAccessToken, signRefreshToken } from "@/lib/auth";
import { isPlatformAdmin } from "@/lib/scenePlatformAdmin";
import { AccountError } from "./errors";
import type { AccountDeps } from "./deps";
import type { UserRecord } from "./store";

// Single place that turns a user row into the existing AuthResponse
// (same JWT shape + refresh-token rotation as before) plus the `sv`
// session-version claim used for revocation.

export function toAuthUser(user: UserRecord): AuthUser {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    role: user.role as UserRole,
    orgId: user.orgId,
    isPlatformAdmin: isPlatformAdmin({ role: user.role as UserRole, email: user.email }),
    emailVerified: user.emailVerifiedAt !== null,
  };
}

export async function issueSession(
  deps: Pick<AccountDeps, "store" | "now">,
  user: UserRecord,
  opts: { touchLogin: boolean },
): Promise<AuthResponse> {
  const payload = {
    userId: user.id,
    orgId: user.orgId,
    role: user.role as UserRole,
    email: user.email,
    sv: user.sessionVersion,
  };
  const accessToken = await signAccessToken(payload);
  const refreshToken = await signRefreshToken(payload);
  await deps.store.setRefreshToken(user.id, await hashToken(refreshToken), opts.touchLogin, deps.now());
  return {
    user: toAuthUser(user),
    org: { id: user.org.id, name: user.org.name, slug: user.org.slug, plan: user.org.plan },
    accessToken,
    refreshToken,
  };
}

/** Session identity from the middleware-verified access token. */
export function sessionFromRequest(req: NextRequest): { userId: string; sessionVersion: number } | null {
  const userId = req.headers.get("x-user-id");
  if (!userId) return null;
  const sv = Number(req.headers.get("x-session-version") ?? "0");
  return { userId, sessionVersion: Number.isInteger(sv) ? sv : 0 };
}

/** Loads the caller and rejects tokens issued before a password reset
 *  (session-version mismatch). Used by account-sensitive routes; the
 *  web client calls /activity on load and focus, so a revoked browser
 *  session is signed out promptly, and /auth/refresh refuses to mint
 *  new tokens for it. */
export async function requireActiveSession(
  deps: Pick<AccountDeps, "store">,
  req: NextRequest,
): Promise<UserRecord> {
  const session = sessionFromRequest(req);
  if (!session) throw new AccountError("UNAUTHORIZED", 401, "Unauthorized");
  const user = await deps.store.findUserById(session.userId);
  if (!user || user.sessionVersion !== session.sessionVersion) {
    throw new AccountError("SESSION_REVOKED", 401, "Your session has ended. Please sign in again.");
  }
  return user;
}

/** Best-effort client IP for rate limiting. On Vercel the platform sets
 *  x-forwarded-for; the first hop is the client. Only ever HMAC'd. */
export function clientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]!.trim() || "unknown";
  return req.headers.get("x-real-ip")?.trim() || req.ip || "unknown";
}
