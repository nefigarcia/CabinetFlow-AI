import { enqueueOnboardingEmails, processEmailJob } from "@/lib/email/worker";
import { sanitizeError } from "@/lib/log";
import { randomToken } from "./crypto";
import type { AccountDeps } from "./deps";
import type { UserRecord } from "./store";

// Side effects after an account is created through VERIFIED signup.
// None of these may fail the registration: the account already exists and
// the user must be signed in even if the email provider or an analytics
// write is down. The queue + cron recover anything not sent here.

const INLINE_WELCOME_TIMEOUT_MS = 4000;

export async function onVerifiedAccountCreated(
  deps: AccountDeps,
  user: UserRecord,
  method: "email" | "google",
): Promise<void> {
  const now = deps.now();
  try {
    await deps.store.recordProductEvent({
      type: "registration_completed",
      userId: user.id,
      orgId: user.orgId,
      dedupeKey: `registration_completed:${user.id}`,
      metadata: { method },
      createdAt: now,
    });
    await deps.store.recordProductEvent({
      type: "email_verified",
      userId: user.id,
      orgId: user.orgId,
      dedupeKey: `email_verified:${user.id}`,
      metadata: { method },
      createdAt: now,
    });
  } catch (err) {
    deps.log.warn("account.events_failed", { error: sanitizeError(err) });
  }

  let welcomeJobId: string | null = null;
  try {
    welcomeJobId = await enqueueOnboardingEmails(deps, user);
  } catch (err) {
    deps.log.error("email.enqueue_failed", { userId: user.id, error: sanitizeError(err) });
    return;
  }
  if (!welcomeJobId) return;

  // Attempt the welcome email now, bounded in time. If this times out or
  // fails, the job stays SCHEDULED (or its claim is recovered) and the cron
  // worker delivers it — the stable idempotency key prevents a duplicate.
  const attempt = processEmailJob(deps, welcomeJobId, `inline:${randomToken(6)}`).catch((err) => {
    deps.log.warn("email.welcome_inline_failed", { error: sanitizeError(err) });
    return null;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([attempt, new Promise((r) => (timer = setTimeout(r, INLINE_WELCOME_TIMEOUT_MS)))]);
  clearTimeout(timer);
}
