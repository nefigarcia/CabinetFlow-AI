import {
  maskEmail,
  normalizeEmail,
  type CompletedRegistrationResponse,
  type RegisterRequestInput,
  type RegistrationStartedResponse,
} from "@woodcraft/shared";
import { makeOrgSlug } from "@/lib/auth";
import { accountExistsEmail, verificationCodeEmail } from "@/lib/email/templates";
import { sendSecurityEmail } from "@/lib/email/security";
import { CODE_TTL_MS, RESEND_COOLDOWN_MS, assertCanIssueCode, checkCode, issueCode } from "./codes";
import { randomToken, sha256Hex } from "./crypto";
import { AccountError } from "./errors";
import { checkLimit, enforceLimit } from "./limits";
import { onVerifiedAccountCreated } from "./lifecycle";
import { issueSession } from "./session";
import type { AccountDeps } from "./deps";
import type { NewAccountResult, PendingRegistrationRecord } from "./store";

// Verified email/password registration:
//   register → PendingRegistration + emailed 6-digit code (no org, no user,
//   no tokens) → verify → ONE transaction consumes the code and creates the
//   Organization + owner User → existing AuthResponse is issued.

export const PENDING_TTL_MS = 24 * 3600_000;

const neutralSendFailure = () =>
  new AccountError("EMAIL_SEND_FAILED", 503, "We couldn't send the verification email right now. Please try again in a minute.");

function startedResponse(token: string, email: string, now: Date): RegistrationStartedResponse {
  return {
    registrationToken: token,
    emailMasked: maskEmail(email),
    resendAvailableAt: new Date(now.getTime() + RESEND_COOLDOWN_MS).toISOString(),
    codeExpiresAt: new Date(now.getTime() + CODE_TTL_MS).toISOString(),
  };
}

/** Sends either the code or — when the address already has an account —
 *  a "you already have an account" notice. The HTTP response is identical
 *  in both cases, so registration cannot be used to probe for accounts. */
async function sendRegistrationEmail(
  deps: AccountDeps,
  pending: PendingRegistrationRecord,
  firstName: string | null,
): Promise<boolean> {
  const existing = await deps.store.findUserByEmail(pending.email);
  // Always mint a challenge (same DB work + timing on both paths).
  const { code, challenge } = await issueCode(
    deps,
    { purpose: "registration", pendingRegistrationId: pending.id },
    pending.email,
  );
  if (existing) {
    return sendSecurityEmail(deps, {
      userId: existing.id,
      to: pending.email,
      template: "account_exists",
      dedupeKey: `account_exists:${challenge.id}`,
      message: accountExistsEmail({
        firstName: existing.firstName,
        loginUrl: `${deps.appUrl}/login`,
        forgotPasswordUrl: `${deps.appUrl}/forgot-password`,
      }),
    });
  }
  return sendSecurityEmail(deps, {
    userId: null,
    to: pending.email,
    template: "verification_code",
    dedupeKey: `verification_code:${challenge.id}`,
    message: verificationCodeEmail({ firstName, code, expiresInMinutes: CODE_TTL_MS / 60_000 }),
  });
}

export async function startEmailRegistration(
  deps: AccountDeps,
  input: RegisterRequestInput,
  ip: string,
): Promise<RegistrationStartedResponse> {
  const email = normalizeEmail(input.email);
  await enforceLimit(deps, "registerPerIp", ip);
  await enforceLimit(deps, "registerPerEmail", email);

  const now = deps.now();
  const token = randomToken(32);
  const pending = await deps.store.createPendingRegistration({
    clientTokenHash: sha256Hex(token),
    email,
    method: "email",
    passwordHash: await deps.hasher.hash(input.password),
    firstName: input.firstName.trim(),
    lastName: input.lastName.trim(),
    orgName: input.orgName.trim(),
    googleSub: null,
    emailTrusted: false,
    expiresAt: new Date(now.getTime() + PENDING_TTL_MS),
  });

  const sent = await sendRegistrationEmail(deps, pending, pending.firstName);
  if (!sent) throw neutralSendFailure();
  deps.log.info("registration.started", { pendingId: pending.id, to: maskEmail(email) });
  return startedResponse(token, email, now);
}

async function loadLivePending(
  deps: AccountDeps,
  registrationToken: string,
  method?: "email" | "google",
): Promise<PendingRegistrationRecord> {
  const pending = await deps.store.findPendingByTokenHash(sha256Hex(registrationToken));
  const now = deps.now();
  if (!pending || (method && pending.method !== method)) {
    throw new AccountError("REGISTRATION_NOT_FOUND", 404, "This sign-up session has expired. Please start again.");
  }
  if (pending.completedAt) {
    throw new AccountError("REGISTRATION_COMPLETED", 409, "This account has already been created. Please sign in.");
  }
  if (pending.expiresAt.getTime() <= now.getTime()) {
    throw new AccountError("REGISTRATION_EXPIRED", 410, "This sign-up session has expired. Please start again.");
  }
  return pending;
}

export async function resendRegistrationCode(
  deps: AccountDeps,
  registrationToken: string,
  ip: string,
): Promise<RegistrationStartedResponse> {
  const pending = await loadLivePending(deps, registrationToken);
  if (pending.method === "google" && pending.emailTrusted) {
    throw new AccountError("CODE_NOT_REQUIRED", 400, "No code is needed for this sign-up.");
  }
  await enforceLimit(deps, "resendPerIp", ip);
  await assertCanIssueCode(deps, { purpose: "registration", pendingRegistrationId: pending.id });
  await enforceLimit(deps, "resendPerEmail", pending.email);

  const sent = await sendRegistrationEmail(deps, pending, pending.firstName);
  if (!sent) throw neutralSendFailure();
  return startedResponse(registrationToken, pending.email, deps.now());
}

export function accountCreationError(result: Exclude<NewAccountResult, { ok: true }>): AccountError {
  switch (result.reason) {
    case "already_completed":
      return new AccountError("REGISTRATION_COMPLETED", 409, "This account has already been created. Please sign in.");
    case "challenge_unavailable":
      return new AccountError("CODE_ALREADY_USED", 409, "This code has already been used or has expired.");
    case "email_taken":
      return new AccountError("ACCOUNT_EXISTS", 409, "An account with this email already exists. Please sign in.");
    case "identity_taken":
      return new AccountError("ACCOUNT_EXISTS", 409, "This Google account is already connected. Please sign in.");
  }
}

export async function verifyEmailRegistration(
  deps: AccountDeps,
  input: { registrationToken: string; code: string },
  ip: string,
): Promise<CompletedRegistrationResponse> {
  await enforceLimit(deps, "verifyPerIp", ip);
  const pending = await loadLivePending(deps, input.registrationToken, "email");
  const perEmail = await checkLimit(deps, "verifyPerEmail", pending.email);
  if (!perEmail.allowed) {
    throw new AccountError("RATE_LIMITED", 429, "Too many attempts. Please wait and try again.", {
      retryAfterSeconds: perEmail.retryAfterSeconds,
    });
  }

  const challengeId = await checkCode(
    deps,
    { purpose: "registration", pendingRegistrationId: pending.id },
    input.code,
  );

  const now = deps.now();
  const result = await deps.store.createAccountFromPending({
    now,
    pendingRegistrationId: pending.id,
    challengeId,
    email: pending.email,
    passwordHash: pending.passwordHash,
    firstName: pending.firstName ?? "",
    lastName: pending.lastName ?? "",
    orgName: pending.orgName ?? "",
    orgSlug: makeOrgSlug(pending.orgName ?? "workspace"),
    signupMethod: "email",
    enrollOnboardingEmails: true,
    googleIdentity: null,
  });
  if (!result.ok) throw accountCreationError(result);

  deps.log.info("registration.verified", { userId: result.user.id, method: "email" });
  await onVerifiedAccountCreated(deps, result.user, "email");
  const auth = await issueSession(deps, result.user, { touchLogin: true });
  return { ...auth, isNewAccount: true };
}

export { loadLivePending };
