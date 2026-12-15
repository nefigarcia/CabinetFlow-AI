import { generateNumericCode, hashVerificationCode, safeEqualHex } from "./crypto";
import { AccountError } from "./errors";
import type { AccountDeps } from "./deps";
import type { ChallengeRecord, ChallengeSubject } from "./store";

// Six-digit email verification codes shared by signup, Google completion
// and historical-account verification.

export const CODE_TTL_MS = 10 * 60_000;
export const CODE_MAX_ATTEMPTS = 5;
export const RESEND_COOLDOWN_MS = 60_000;
/** Codes per subject per hour, independent of IP / email limits. */
export const MAX_CODES_PER_HOUR = 5;

function subjectId(subject: ChallengeSubject): string {
  return subject.purpose === "registration" ? subject.pendingRegistrationId : subject.userId;
}

/** Creates a fresh challenge (invalidating older ones) and returns the
 *  plaintext code for the caller to email. The code is never persisted. */
export async function issueCode(
  deps: Pick<AccountDeps, "store" | "secret" | "now">,
  subject: ChallengeSubject,
  email: string,
): Promise<{ code: string; challenge: ChallengeRecord }> {
  const now = deps.now();
  const code = generateNumericCode(6);
  const challenge = await deps.store.replaceChallenge({
    subject,
    email,
    codeHash: hashVerificationCode(deps.secret, subject.purpose, subjectId(subject), code),
    expiresAt: new Date(now.getTime() + CODE_TTL_MS),
    maxAttempts: CODE_MAX_ATTEMPTS,
    now,
  });
  return { code, challenge };
}

/** Enforces the 60s resend cooldown and the hourly per-subject cap.
 *  Returns when the next resend becomes available. */
export async function assertCanIssueCode(
  deps: Pick<AccountDeps, "store" | "now">,
  subject: ChallengeSubject,
): Promise<void> {
  const now = deps.now();
  const latest = await deps.store.findLatestChallenge(subject);
  if (latest) {
    const availableAt = latest.createdAt.getTime() + RESEND_COOLDOWN_MS;
    if (availableAt > now.getTime()) {
      const retryAfterSeconds = Math.ceil((availableAt - now.getTime()) / 1000);
      throw new AccountError("RESEND_COOLDOWN", 429, `Please wait ${retryAfterSeconds}s before requesting a new code.`, {
        retryAfterSeconds,
        resendAvailableAt: new Date(availableAt).toISOString(),
      });
    }
  }
  const recent = await deps.store.countChallengesSince(subject, new Date(now.getTime() - 3600_000));
  if (recent >= MAX_CODES_PER_HOUR) {
    throw new AccountError("RATE_LIMITED", 429, "Too many codes requested. Please try again later.", {
      retryAfterSeconds: 3600,
    });
  }
}

/** Checks a submitted code against the subject's live challenge. Counts the
 *  attempt atomically BEFORE comparing, so parallel guesses cannot exceed
 *  the limit. Returns the challenge id on success (not yet consumed — the
 *  caller consumes it inside its own transaction). */
export async function checkCode(
  deps: Pick<AccountDeps, "store" | "secret" | "now">,
  subject: ChallengeSubject,
  code: string,
): Promise<string> {
  const now = deps.now();
  const challenge = await deps.store.findLatestChallenge(subject);
  if (!challenge || challenge.invalidatedAt) {
    throw new AccountError("CODE_EXPIRED", 400, "This code has expired. Request a new one.");
  }
  if (challenge.consumedAt) {
    throw new AccountError("CODE_ALREADY_USED", 409, "This code has already been used.");
  }
  if (challenge.expiresAt.getTime() <= now.getTime()) {
    throw new AccountError("CODE_EXPIRED", 400, "This code has expired. Request a new one.");
  }
  if (challenge.attempts >= challenge.maxAttempts) {
    throw new AccountError("TOO_MANY_ATTEMPTS", 429, "Too many incorrect attempts. Request a new code.");
  }
  const counted = await deps.store.recordChallengeAttempt(challenge.id, now);
  if (!counted) {
    throw new AccountError("TOO_MANY_ATTEMPTS", 429, "Too many incorrect attempts. Request a new code.");
  }
  const expected = hashVerificationCode(deps.secret, subject.purpose, subjectId(subject), code);
  if (!safeEqualHex(expected, challenge.codeHash)) {
    const remaining = Math.max(0, challenge.maxAttempts - (challenge.attempts + 1));
    if (remaining === 0) {
      throw new AccountError("TOO_MANY_ATTEMPTS", 429, "Too many incorrect attempts. Request a new code.");
    }
    throw new AccountError("INVALID_CODE", 400, "That code isn't right. Check the email and try again.", {
      attemptsRemaining: remaining,
    });
  }
  return challenge.id;
}
