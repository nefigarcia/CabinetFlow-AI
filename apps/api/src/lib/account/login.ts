import { normalizeEmail, type AuthResponse, type RefreshResponse } from "@woodcraft/shared";
import { compareToken, hashToken, signAccessToken, signRefreshToken, tokenSessionVersion, verifyRefreshToken } from "@/lib/auth";
import { AccountError } from "./errors";
import { enforceLimit } from "./limits";
import { issueSession } from "./session";
import type { AccountDeps } from "./deps";

// Password sign-in and refresh-token rotation (same behaviour as before,
// plus: normalized email lookup, Google-only accounts safely rejected,
// persistent brute-force limits, and session-version revocation).

const invalidCredentials = () => new AccountError("INVALID_CREDENTIALS", 401, "Invalid email or password");

export async function loginWithPassword(
  deps: AccountDeps,
  input: { email: string; password: string },
  ip: string,
): Promise<AuthResponse> {
  const email = normalizeEmail(input.email);
  await enforceLimit(deps, "loginPerIp", ip);
  await enforceLimit(deps, "loginPerEmail", email);

  const user = await deps.store.findUserByEmail(email);
  // Always run exactly one bcrypt comparison: missing accounts and
  // Google-only accounts (NULL hash) compare against a dummy hash, so they
  // are indistinguishable by timing and can never match.
  const hash = user?.passwordHash ?? (await deps.hasher.dummyHash());
  const match = await deps.hasher.compare(input.password, hash);
  if (!user || user.passwordHash === null || !match) throw invalidCredentials();

  return issueSession(deps, user, { touchLogin: true });
}

export async function refreshSession(
  deps: Pick<AccountDeps, "store" | "now">,
  refreshToken: string,
): Promise<RefreshResponse> {
  let userId: string;
  let sv: number;
  try {
    const payload = await verifyRefreshToken(refreshToken);
    userId = payload.userId;
    sv = tokenSessionVersion(payload);
  } catch {
    throw new AccountError("TOKEN_INVALID", 401, "Invalid or expired refresh token");
  }

  const user = await deps.store.findUserById(userId);
  if (!user || !user.refreshToken) throw new AccountError("TOKEN_INVALID", 401, "Invalid refresh token");
  if (user.sessionVersion !== sv) {
    throw new AccountError("SESSION_REVOKED", 401, "Your session has ended. Please sign in again.");
  }

  if (!(await compareToken(refreshToken, user.refreshToken))) {
    // Possible token reuse — clear stored token (rotation violation).
    await deps.store.setRefreshToken(user.id, null, false, deps.now());
    throw new AccountError("TOKEN_REUSE", 401, "Refresh token reuse detected");
  }

  const payload = {
    userId: user.id,
    orgId: user.orgId,
    role: user.role as "owner" | "admin" | "designer" | "viewer",
    email: user.email,
    sv: user.sessionVersion,
  };
  const accessToken = await signAccessToken(payload);
  const newRefreshToken = await signRefreshToken(payload);
  await deps.store.setRefreshToken(user.id, await hashToken(newRefreshToken), false, deps.now());
  return { accessToken, refreshToken: newRefreshToken };
}

export { issueSession };
