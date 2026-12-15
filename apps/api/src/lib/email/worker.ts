import {
  decideOnboardingReminder,
  maskEmail,
  onboardingEmailBlockReason,
} from "@woodcraft/shared";
import { randomToken } from "@/lib/account/crypto";
import type { AccountDeps } from "@/lib/account/deps";
import type { EmailJobRecord, JobOutcome, UserRecord } from "@/lib/account/store";
import { sanitizeError } from "@/lib/log";
import { EmailSendError, type OutgoingEmail } from "./provider";
import { reminderNoProjectEmail, reminderProjectEmail, welcomeEmail, type RenderedEmail } from "./templates";
import { createUnsubscribeToken, oneClickUnsubscribeUrl, unsubscribePageUrl } from "./unsubscribe";

// Database-backed email queue worker. Invoked by the protected cron route
// (Vercel Cron and/or an external scheduler) and, for the welcome email,
// once inline right after registration. Safe to run concurrently:
//   · claiming is a conditional UPDATE (SCHEDULED → PROCESSING) — one winner;
//   · results are written only while the claim is still held;
//   · crashed claims are recovered after STALE_LOCK_MS;
//   · the provider idempotency key is stable per job (`cf-email:<dedupeKey>`)
//     so a retry after "provider accepted, DB write failed" is deduplicated
//     by Resend, and email_jobs.dedupe_key keeps permanent DB-level dedupe.

export const ONBOARDING_TEMPLATES = {
  welcome: "welcome",
  reminder: "onboarding_reminder",
} as const;

export const REMINDER_DELAY_MS = 24 * 3600_000;
export const STALE_LOCK_MS = 10 * 60_000;
export const DEFAULT_BATCH_SIZE = 25;
export const MAX_BATCH_SIZE = 100;
/** Backoff: 2m, 8m, 32m, ~2h — all retries land well inside Resend's
 *  24h idempotency-key window. */
const BACKOFF_BASE_MS = 2 * 60_000;
/** Onboarding mail that is this late is no longer relevant — skip it. */
const MAX_LATENESS_MS: Record<string, number> = {
  welcome: 48 * 3600_000,
  onboarding_reminder: 72 * 3600_000,
};

export function backoffMs(attempts: number): number {
  return BACKOFF_BASE_MS * 4 ** Math.max(0, attempts - 1);
}

// ─── Enqueue ────────────────────────────────────────────────────────────

/** Schedules welcome (now) + reminder (+24h) for a NEWLY verified user.
 *  Dedupe keys make this idempotent. Returns the welcome job id when one
 *  was created by this call. */
export async function enqueueOnboardingEmails(
  deps: Pick<AccountDeps, "store" | "now" | "onboardingEmails">,
  user: Pick<UserRecord, "id" | "email" | "onboardingEmailsEnrolledAt">,
): Promise<string | null> {
  if (!deps.onboardingEmails || !user.onboardingEmailsEnrolledAt) return null;
  const now = deps.now();
  const welcome = await deps.store.createEmailJob({
    userId: user.id,
    toEmail: user.email,
    template: ONBOARDING_TEMPLATES.welcome,
    category: "onboarding",
    dedupeKey: `welcome:${user.id}`,
    status: "SCHEDULED",
    scheduledAt: now,
  });
  await deps.store.createEmailJob({
    userId: user.id,
    toEmail: user.email,
    template: ONBOARDING_TEMPLATES.reminder,
    category: "onboarding",
    dedupeKey: `onboarding_reminder:${user.id}`,
    status: "SCHEDULED",
    scheduledAt: new Date(now.getTime() + REMINDER_DELAY_MS),
  });
  return welcome?.id ?? null;
}

// ─── Processing ─────────────────────────────────────────────────────────

export interface WorkerSummary {
  recovered: number;
  claimed: number;
  sent: number;
  skipped: number;
  retried: number;
  failed: number;
  cancelled: number;
}

export async function processEmailQueue(
  deps: AccountDeps,
  opts: { batchSize?: number; workerId?: string } = {},
): Promise<WorkerSummary> {
  const workerId = opts.workerId ?? `cron:${randomToken(6)}`;
  const limit = Math.min(MAX_BATCH_SIZE, Math.max(1, opts.batchSize ?? DEFAULT_BATCH_SIZE));
  const now = deps.now();
  const summary: WorkerSummary = { recovered: 0, claimed: 0, sent: 0, skipped: 0, retried: 0, failed: 0, cancelled: 0 };

  summary.recovered = await deps.store.recoverStaleEmailJobs(new Date(now.getTime() - STALE_LOCK_MS), now);
  const ids = await deps.store.findDueEmailJobIds(now, limit);
  for (const id of ids) {
    const outcome = await processEmailJob(deps, id, workerId);
    if (!outcome) continue;
    summary.claimed++;
    if (outcome.status === "SENT") summary.sent++;
    else if (outcome.status === "SKIPPED") summary.skipped++;
    else if (outcome.status === "SCHEDULED") summary.retried++;
    else if (outcome.status === "FAILED") summary.failed++;
    else if (outcome.status === "CANCELLED") summary.cancelled++;
  }
  deps.log.info("email.worker.run", { workerId, ...summary });
  return summary;
}

/** Claims and processes one job. Returns null when another worker owns it
 *  or it is not due. */
export async function processEmailJob(
  deps: AccountDeps,
  jobId: string,
  workerId: string,
): Promise<JobOutcome | null> {
  const job = await deps.store.claimEmailJob(jobId, workerId, deps.now());
  if (!job) return null;
  let outcome: JobOutcome;
  try {
    outcome = await runJob(deps, job);
  } catch (err) {
    // Unexpected (DB / render) failure — retry with backoff.
    outcome = retryOrFail(job, err, deps.now());
  }
  try {
    const written = await deps.store.finishEmailJob(job.id, workerId, outcome);
    if (!written) deps.log.warn("email.worker.lost_claim", { jobId: job.id, workerId });
  } catch (err) {
    // e.g. the provider accepted the message but the DB write failed. The
    // job stays PROCESSING; stale-lock recovery re-runs it with the SAME
    // idempotency key, so the provider returns the original message
    // instead of sending a duplicate.
    deps.log.error("email.worker.finish_failed", { jobId: job.id, error: sanitizeError(err) });
  }
  deps.log.info("email.job.done", {
    jobId: job.id,
    template: job.template,
    status: outcome.status,
    attempt: job.attempts,
    skipReason: outcome.skipReason ?? undefined,
    variant: outcome.variant ?? undefined,
  });
  return outcome;
}

function retryOrFail(job: EmailJobRecord, err: unknown, now: Date): JobOutcome {
  const lastError = sanitizeError(err);
  const retryable = !(err instanceof EmailSendError) || err.retryable;
  if (retryable && job.attempts < job.maxAttempts) {
    return { status: "SCHEDULED", scheduledAt: new Date(now.getTime() + backoffMs(job.attempts)), lastError };
  }
  return { status: "FAILED", lastError };
}

async function runJob(deps: AccountDeps, job: EmailJobRecord): Promise<JobOutcome> {
  const now = deps.now();
  if (job.category !== "onboarding") {
    // Security mail is sent inline and never queued for retry (it would
    // require persisting the secret). Anything else here is unexpected.
    return { status: "CANCELLED", skipReason: "not_queueable" };
  }

  const user = job.userId ? await deps.store.findUserById(job.userId) : null;
  const block = onboardingEmailBlockReason({
    enabled: deps.onboardingEmails,
    userExists: user !== null,
    emailVerified: user?.emailVerifiedAt != null,
    optedOut: user?.onboardingEmailsOptOutAt != null,
    suppressed: await deps.store.isSuppressed(job.toEmail),
  });
  if (block === "user_missing") return { status: "CANCELLED", skipReason: block };
  if (block) return { status: "SKIPPED", skipReason: block };
  if (!user!.onboardingEmailsEnrolledAt) return { status: "SKIPPED", skipReason: "not_enrolled" };
  if (user!.email.toLowerCase() !== job.toEmail.toLowerCase()) {
    return { status: "SKIPPED", skipReason: "recipient_changed" };
  }
  const lateness = now.getTime() - job.scheduledAt.getTime();
  const maxLate = MAX_LATENESS_MS[job.template];
  if (maxLate !== undefined && lateness > maxLate) {
    return { status: "SKIPPED", skipReason: "too_late" };
  }

  const rendered = await renderOnboardingEmail(deps, job, user!);
  if (rendered.kind === "skip") return { status: "SKIPPED", skipReason: rendered.reason };

  // Reply-To (the monitored founder inbox) is set by the provider from
  // EMAIL_REPLY_TO on every message.
  const unsubToken = createUnsubscribeToken(deps.secret, user!.id);
  const email: OutgoingEmail = {
    to: job.toEmail,
    ...rendered.message,
    headers: {
      "List-Unsubscribe": `<${oneClickUnsubscribeUrl(deps.apiUrl, unsubToken)}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
    tags: [
      { name: "category", value: "onboarding" },
      { name: "template", value: job.template },
    ],
  };

  try {
    const res = await deps.email.send(email, { idempotencyKey: `cf-email:${job.dedupeKey}` });
    deps.log.info("email.onboarding.sent", { jobId: job.id, template: job.template, to: maskEmail(job.toEmail) });
    return {
      status: "SENT",
      providerMessageId: res.providerMessageId,
      sentAt: deps.now(),
      variant: rendered.variant,
      lastError: null,
    };
  } catch (err) {
    return { ...retryOrFail(job, err, deps.now()), variant: rendered.variant };
  }
}

type Rendered =
  | { kind: "send"; message: RenderedEmail; variant: string }
  | { kind: "skip"; reason: string };

async function renderOnboardingEmail(
  deps: AccountDeps,
  job: EmailJobRecord,
  user: UserRecord,
): Promise<Rendered> {
  const unsubscribeUrl = unsubscribePageUrl(deps.appUrl, createUnsubscribeToken(deps.secret, user.id));
  const footer = { unsubscribeUrl, postalAddress: deps.postalAddress };

  if (job.template === ONBOARDING_TEMPLATES.welcome) {
    return {
      kind: "send",
      variant: "welcome",
      message: welcomeEmail({
        firstName: user.firstName,
        ctaUrl: `${deps.appUrl}/onboarding?src=welcome`,
        ...footer,
      }),
    };
  }

  if (job.template === ONBOARDING_TEMPLATES.reminder) {
    // Evaluated at SEND time from live data, using the same derivation as
    // the /onboarding page. Projects come only from the recipient's own
    // organization; a deleted project simply isn't found.
    const status = await deps.store.getOnboardingStatus(user.orgId);
    const project = status.firstProject
      ? await deps.store.findReminderProject(user.orgId, status.firstProject.id)
      : null;
    const decision = decideOnboardingReminder(status, project);
    if (decision.action === "skip") return { kind: "skip", reason: decision.reason };
    const src = "src=onboarding_reminder";
    if (decision.variant === "project") {
      return {
        kind: "send",
        variant: "project",
        message: reminderProjectEmail({
          firstName: user.firstName,
          projectName: decision.projectName,
          nameSafeForSubject: decision.nameSafeForSubject,
          ctaUrl: `${deps.appUrl}/projects/${encodeURIComponent(decision.projectId)}/editor?onboarding=1&${src}`,
          ...footer,
        }),
      };
    }
    return {
      kind: "send",
      variant: "no_project",
      message: reminderNoProjectEmail({ firstName: user.firstName, ctaUrl: `${deps.appUrl}/onboarding?${src}`, ...footer }),
    };
  }

  return { kind: "skip", reason: "unknown_template" };
}
