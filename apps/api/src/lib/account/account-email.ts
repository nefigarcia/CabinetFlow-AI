import { maskEmail, utcDay, type ActivityEvent, type EmailCtaSource } from "@woodcraft/shared";
import { sendSecurityEmail } from "@/lib/email/security";
import { verificationCodeEmail } from "@/lib/email/templates";
import { sanitizeError } from "@/lib/log";
import { CODE_TTL_MS, RESEND_COOLDOWN_MS, assertCanIssueCode, checkCode, issueCode } from "./codes";
import { AccountError } from "./errors";
import { enforceLimit } from "./limits";
import type { AccountDeps } from "./deps";
import type { UserRecord } from "./store";

// Staged verification for HISTORICAL accounts (created before verified
// signup) and team-invited members: they keep signing in normally, see a
// banner, and can prove mailbox ownership with a 6-digit code. Verifying
// here never enrolls them in onboarding emails.

export async function sendAccountVerificationCode(
  deps: AccountDeps,
  user: UserRecord,
): Promise<{ alreadyVerified: boolean; emailMasked: string; resendAvailableAt: string | null }> {
  if (user.emailVerifiedAt) return { alreadyVerified: true, emailMasked: maskEmail(user.email), resendAvailableAt: null };
  const subject = { purpose: "account_email" as const, userId: user.id };
  await assertCanIssueCode(deps, subject);
  await enforceLimit(deps, "accountCodePerUser", user.id);
  const { code, challenge } = await issueCode(deps, subject, user.email);
  const sent = await sendSecurityEmail(deps, {
    userId: user.id,
    to: user.email,
    template: "verification_code",
    dedupeKey: `verification_code:${challenge.id}`,
    message: verificationCodeEmail({ firstName: user.firstName, code, expiresInMinutes: CODE_TTL_MS / 60_000 }),
  });
  if (!sent) throw new AccountError("EMAIL_SEND_FAILED", 503, "We couldn't send the email right now. Please try again.");
  return {
    alreadyVerified: false,
    emailMasked: maskEmail(user.email),
    resendAvailableAt: new Date(deps.now().getTime() + RESEND_COOLDOWN_MS).toISOString(),
  };
}

export async function confirmAccountEmail(deps: AccountDeps, user: UserRecord, code: string): Promise<void> {
  if (user.emailVerifiedAt) return;
  await enforceLimit(deps, "accountVerifyPerUser", user.id);
  const subject = { purpose: "account_email" as const, userId: user.id };
  const challengeId = await checkCode(deps, subject, code);
  const now = deps.now();
  if (!(await deps.store.consumeChallenge(challengeId, now))) {
    throw new AccountError("CODE_ALREADY_USED", 409, "This code has already been used.");
  }
  await deps.store.markEmailVerified(user.id, now);
  await deps.store
    .recordProductEvent({
      type: "email_verified",
      userId: user.id,
      orgId: user.orgId,
      dedupeKey: `email_verified:${user.id}`,
      metadata: { method: "account_banner" },
      createdAt: now,
    })
    .catch(() => false);
}

// ─── Authenticated product activity ─────────────────────────────────────

export const ACTIVE_WRITE_THROTTLE_MS = 15 * 60_000;

/** Records meaningful authenticated activity (app open/focus, onboarding
 *  view, editor open, email CTA click). Never called by token refresh.
 *  lastActiveAt writes are throttled to one per 15 minutes per user; the
 *  per-day `active_day` event powers retention cohorts. */
export async function recordActivity(
  deps: AccountDeps,
  user: UserRecord,
  input: { event: ActivityEvent; source?: EmailCtaSource },
): Promise<void> {
  const now = deps.now();
  const day = utcDay(now);
  try {
    await deps.store.touchLastActive(user.id, now, new Date(now.getTime() - ACTIVE_WRITE_THROTTLE_MS));
    await deps.store.recordProductEvent({
      type: "active_day",
      userId: user.id,
      orgId: user.orgId,
      dedupeKey: `active_day:${user.id}:${day}`,
      createdAt: now,
    });
    if (input.event === "onboarding_viewed") {
      await deps.store.recordProductEvent({
        type: "onboarding_viewed",
        userId: user.id,
        orgId: user.orgId,
        dedupeKey: `onboarding_viewed:${user.id}`,
        createdAt: now,
      });
    } else if (input.event === "editor_opened") {
      await deps.store.recordProductEvent({
        type: "editor_opened",
        userId: user.id,
        orgId: user.orgId,
        dedupeKey: `editor_opened:${user.id}:${day}`,
        createdAt: now,
      });
    } else if (input.event === "email_cta_clicked" && input.source) {
      await deps.store.recordProductEvent({
        type: "email_cta_clicked",
        userId: user.id,
        orgId: user.orgId,
        dedupeKey: `email_cta_clicked:${user.id}:${input.source}`,
        metadata: { source: input.source },
        createdAt: now,
      });
    }
  } catch (err) {
    deps.log.warn("activity.record_failed", { error: sanitizeError(err) });
  }
}
