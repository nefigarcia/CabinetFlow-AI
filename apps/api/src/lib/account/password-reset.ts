import { maskEmail, normalizeEmail } from "@woodcraft/shared";
import { sendSecurityEmail } from "@/lib/email/security";
import {
  googleAccountPasswordHelpEmail,
  passwordChangedEmail,
  passwordResetEmail,
} from "@/lib/email/templates";
import { randomToken, sha256Hex } from "./crypto";
import { AccountError } from "./errors";
import { checkLimit, enforceLimit } from "./limits";
import type { AccountDeps } from "./deps";

// Forgot / reset password.
//   · The request endpoint ALWAYS answers the same way (no enumeration).
//   · Tokens: 256-bit random, only SHA-256 stored, 30-minute TTL, single
//     use, older tokens invalidated on each new request.
//   · Links are built from the trusted APP_URL and carry the token in the
//     URL FRAGMENT (`#token=`), which browsers never send to servers, in
//     Referer headers, or to analytics beacons.
//   · Nothing is consumed on GET: the page reads the fragment and the token
//     is only consumed by the POST that sets the new password.
//   · Success bumps sessionVersion and clears the refresh token, revoking
//     every existing session, then emails a "password changed" notice.

export const RESET_TOKEN_TTL_MS = 30 * 60_000;

export async function requestPasswordReset(deps: AccountDeps, rawEmail: string, ip: string): Promise<void> {
  const email = normalizeEmail(rawEmail);
  // Over-limit requests get the same neutral answer; they just do nothing.
  const byIp = await checkLimit(deps, "forgotPerIp", ip);
  const byEmail = await checkLimit(deps, "forgotPerEmail", email);
  if (!byIp.allowed || !byEmail.allowed) {
    deps.log.warn("password_reset.rate_limited", { to: maskEmail(email) });
    return;
  }

  const user = await deps.store.findUserByEmail(email);
  if (!user) {
    deps.log.info("password_reset.unknown_email", {});
    return;
  }

  const now = deps.now();
  const token = randomToken(32);
  const tokenHash = sha256Hex(token);
  await deps.store.replaceResetToken({
    userId: user.id,
    tokenHash,
    expiresAt: new Date(now.getTime() + RESET_TOKEN_TTL_MS),
    now,
  });
  const resetUrl = `${deps.appUrl}/reset-password#token=${token}`;
  const minutes = RESET_TOKEN_TTL_MS / 60_000;

  // Google-only accounts (no password): explain how to sign in; offering
  // the same single-use link as an explicit, opt-in "set a password" flow.
  const message =
    user.passwordHash === null
      ? googleAccountPasswordHelpEmail({
          firstName: user.firstName,
          loginUrl: `${deps.appUrl}/login`,
          setPasswordUrl: resetUrl,
          expiresInMinutes: minutes,
        })
      : passwordResetEmail({ firstName: user.firstName, resetUrl, expiresInMinutes: minutes });

  await sendSecurityEmail(deps, {
    userId: user.id,
    to: user.email,
    template: user.passwordHash === null ? "password_help_google" : "password_reset",
    dedupeKey: `password_reset:${tokenHash.slice(0, 32)}`,
    message,
  });
}

const invalidLink = () =>
  new AccountError("RESET_TOKEN_INVALID", 400, "This reset link is invalid or has expired. Please request a new one.");

export async function resetPassword(
  deps: AccountDeps,
  input: { token: string; password: string },
  ip: string,
): Promise<void> {
  await enforceLimit(deps, "resetPerIp", ip);
  const record = await deps.store.findResetToken(sha256Hex(input.token));
  const now = deps.now();
  if (!record || record.usedAt || record.invalidatedAt || record.expiresAt.getTime() <= now.getTime()) {
    throw invalidLink();
  }
  const passwordHash = await deps.hasher.hash(input.password);
  const user = await deps.store.completePasswordReset({
    tokenId: record.id,
    userId: record.userId,
    passwordHash,
    now,
  });
  if (!user) throw invalidLink();

  deps.log.info("password_reset.completed", { userId: user.id });
  await sendSecurityEmail(deps, {
    userId: user.id,
    to: user.email,
    template: "password_changed",
    dedupeKey: `password_changed:${record.id}`,
    message: passwordChangedEmail({
      firstName: user.firstName,
      changedAt: now,
      forgotPasswordUrl: `${deps.appUrl}/forgot-password`,
    }),
  });
}
