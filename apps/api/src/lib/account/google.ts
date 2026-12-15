import {
  isGoogleAuthoritativeEmail,
  maskEmail,
  normalizeEmail,
  type CompletedRegistrationResponse,
  type GoogleAuthResponse,
  type GoogleCompleteRequestInput,
} from "@woodcraft/shared";
import { makeOrgSlug } from "@/lib/auth";
import { sendSecurityEmail } from "@/lib/email/security";
import { verificationCodeEmail } from "@/lib/email/templates";
import { sanitizeError } from "@/lib/log";
import { CODE_TTL_MS, RESEND_COOLDOWN_MS, checkCode, issueCode } from "./codes";
import { hashIdentifier, randomToken, sha256Hex } from "./crypto";
import { AccountError } from "./errors";
import { readGoogleNonceToken, GOOGLE_NONCE_TTL_MS, type GoogleIdentityClaims } from "./google-verifier";
import { enforceLimit } from "./limits";
import { onVerifiedAccountCreated } from "./lifecycle";
import { accountCreationError, loadLivePending } from "./registration";
import { issueSession } from "./session";
import type { AccountDeps } from "./deps";

// Google Identity Services sign-up / sign-in.
//
//   · Returning user (identity linked by immutable `sub`) → signed in.
//   · Email belongs to an existing account but no link → NOT linked
//     automatically ("link_required"); the user signs in the usual way and
//     connects Google from Settings (authenticated linking).
//   · New user → PendingRegistration; a short completion step collects the
//     workshop name. If Google isn't authoritative for the mailbox (not
//     Gmail, no matching Workspace `hd`), a 6-digit code is also required.

const GOOGLE_PENDING_TTL_MS = 60 * 60_000;

const invalidCredential = () =>
  new AccountError("GOOGLE_TOKEN_INVALID", 401, "Google sign-in failed. Please try again.");

/** Verifies the credential + nonce binding and returns trusted claims. */
export async function verifyGoogleCredential(
  deps: AccountDeps,
  credential: string,
  nonceToken: string,
): Promise<GoogleIdentityClaims> {
  const now = deps.now();
  const nonce = readGoogleNonceToken(deps.secret, nonceToken, now);
  if (!nonce) throw invalidCredential();

  let claims: GoogleIdentityClaims;
  try {
    claims = await deps.google.verify(credential);
  } catch (err) {
    deps.log.warn("google.verify_failed", { error: sanitizeError(err) });
    throw invalidCredential();
  }
  if (!claims.nonce || claims.nonce !== nonce) throw invalidCredential();

  // Single-use nonce: a second presentation of the same token is a replay.
  const once = await deps.limiter.hit(
    `gnonce:${hashIdentifier(deps.secret, nonce)}`,
    1,
    Math.ceil(GOOGLE_NONCE_TTL_MS / 1000),
    now,
  );
  if (!once.allowed) throw invalidCredential();

  if (!claims.emailVerified) {
    throw new AccountError(
      "GOOGLE_EMAIL_UNVERIFIED",
      403,
      "Your Google account's email address isn't verified. Sign up with email instead.",
    );
  }
  return claims;
}

export async function startGoogleSignIn(
  deps: AccountDeps,
  input: { credential: string; nonceToken: string },
  ip: string,
): Promise<GoogleAuthResponse> {
  await enforceLimit(deps, "googlePerIp", ip);
  const claims = await verifyGoogleCredential(deps, input.credential, input.nonceToken);
  const email = normalizeEmail(claims.email);
  const authoritative = isGoogleAuthoritativeEmail(email, claims.hostedDomain);
  const now = deps.now();

  // 1. Linked identity → sign in with the existing org / role / session.
  const linked = await deps.store.findUserByIdentity("google", claims.sub);
  if (linked) {
    await deps.store.touchIdentity("google", claims.sub, now);
    if (!linked.emailVerifiedAt && authoritative && normalizeEmail(linked.email) === email) {
      await deps.store.markEmailVerified(linked.id, now);
      linked.emailVerifiedAt = now;
    }
    const auth = await issueSession(deps, linked, { touchLogin: true });
    return { status: "signed_in", ...auth, isNewAccount: false };
  }

  // 2. Existing account with this email but no link → never auto-merge.
  const existing = await deps.store.findUserByEmail(email);
  if (existing) {
    deps.log.info("google.link_required", { userId: existing.id });
    return { status: "link_required", emailMasked: maskEmail(email) };
  }

  // 3. New account → pending registration + completion step.
  const token = randomToken(32);
  const pending = await deps.store.createPendingRegistration({
    clientTokenHash: sha256Hex(token),
    email,
    method: "google",
    passwordHash: null,
    firstName: claims.givenName?.trim().slice(0, 100) || null,
    lastName: claims.familyName?.trim().slice(0, 100) || null,
    orgName: null,
    googleSub: claims.sub,
    emailTrusted: authoritative,
    expiresAt: new Date(now.getTime() + GOOGLE_PENDING_TTL_MS),
  });

  let resendAvailableAt: string | null = null;
  if (!authoritative) {
    const { code, challenge } = await issueCode(
      deps,
      { purpose: "registration", pendingRegistrationId: pending.id },
      email,
    );
    const sent = await sendSecurityEmail(deps, {
      userId: null,
      to: email,
      template: "verification_code",
      dedupeKey: `verification_code:${challenge.id}`,
      message: verificationCodeEmail({
        firstName: pending.firstName,
        code,
        expiresInMinutes: CODE_TTL_MS / 60_000,
      }),
    });
    if (!sent) {
      throw new AccountError("EMAIL_SEND_FAILED", 503, "We couldn't send the verification email right now. Please try again.");
    }
    resendAvailableAt = new Date(now.getTime() + RESEND_COOLDOWN_MS).toISOString();
  }

  return {
    status: "needs_profile",
    registrationToken: token,
    emailMasked: maskEmail(email),
    firstName: pending.firstName ?? "",
    lastName: pending.lastName ?? "",
    requiresEmailCode: !authoritative,
    resendAvailableAt,
  };
}

export async function completeGoogleRegistration(
  deps: AccountDeps,
  input: GoogleCompleteRequestInput,
  ip: string,
): Promise<CompletedRegistrationResponse> {
  await enforceLimit(deps, "verifyPerIp", ip);
  const pending = await loadLivePending(deps, input.registrationToken, "google");
  if (!pending.googleSub) throw new AccountError("REGISTRATION_NOT_FOUND", 404, "This sign-up session has expired.");

  let challengeId: string | null = null;
  if (!pending.emailTrusted) {
    if (!input.code) {
      throw new AccountError("CODE_REQUIRED", 400, "Enter the 6-digit code we emailed you.");
    }
    challengeId = await checkCode(deps, { purpose: "registration", pendingRegistrationId: pending.id }, input.code);
  }

  const result = await deps.store.createAccountFromPending({
    now: deps.now(),
    pendingRegistrationId: pending.id,
    challengeId,
    email: pending.email,
    passwordHash: null,
    firstName: input.firstName.trim(),
    lastName: input.lastName.trim(),
    orgName: input.orgName.trim(),
    orgSlug: makeOrgSlug(input.orgName),
    signupMethod: "google",
    enrollOnboardingEmails: true,
    googleIdentity: { sub: pending.googleSub, email: pending.email },
  });
  if (!result.ok) throw accountCreationError(result);

  deps.log.info("registration.verified", { userId: result.user.id, method: "google" });
  await onVerifiedAccountCreated(deps, result.user, "google");
  const auth = await issueSession(deps, result.user, { touchLogin: true });
  return { ...auth, isNewAccount: true };
}

/** Authenticated linking: the caller is already signed in (session proves
 *  account ownership) and presents a fresh Google credential. */
export async function linkGoogleToUser(
  deps: AccountDeps,
  userId: string,
  input: { credential: string; nonceToken: string },
): Promise<{ linked: true }> {
  const claims = await verifyGoogleCredential(deps, input.credential, input.nonceToken);
  const result = await deps.store.linkIdentity({
    userId,
    provider: "google",
    providerAccountId: claims.sub,
    email: normalizeEmail(claims.email),
  });
  if (result === "identity_taken") {
    throw new AccountError("GOOGLE_ALREADY_LINKED", 409, "That Google account is already connected to another CabinetFlow account.");
  }
  if (result === "provider_taken") {
    throw new AccountError("GOOGLE_LINK_EXISTS", 409, "A different Google account is already connected. Disconnect it first.");
  }
  deps.log.info("google.linked", { userId });
  return { linked: true };
}
