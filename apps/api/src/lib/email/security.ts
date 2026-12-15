import { maskEmail } from "@woodcraft/shared";
import { sanitizeError } from "@/lib/log";
import { randomToken } from "@/lib/account/crypto";
import type { AccountDeps } from "@/lib/account/deps";
import type { RenderedEmail } from "./templates";

// Immediate send for security emails (verification codes, reset links,
// password-changed notices). These are NEVER queued for later because the
// queue would have to persist the secret they carry. Each send is still
// logged as an email_jobs row (no body, no secret) so delivery webhooks,
// bounces and admin metrics cover them, and `dedupeKey` prevents a
// double-send of the same logical message.

export async function sendSecurityEmail(
  deps: Pick<AccountDeps, "store" | "email" | "now" | "log">,
  input: {
    userId: string | null;
    to: string;
    template: string;
    dedupeKey: string;
    message: RenderedEmail;
  },
): Promise<boolean> {
  const now = deps.now();
  const workerId = `inline:${randomToken(6)}`;
  const job = await deps.store.createEmailJob({
    userId: input.userId,
    toEmail: input.to,
    template: input.template,
    category: "security",
    dedupeKey: input.dedupeKey,
    status: "PROCESSING",
    scheduledAt: now,
    lockedAt: now,
    lockedBy: workerId,
    attempts: 1,
    maxAttempts: 1,
  });
  if (!job) {
    deps.log.warn("email.security.duplicate", { template: input.template });
    return false;
  }
  try {
    const res = await deps.email.send(
      {
        to: input.to,
        ...input.message,
        tags: [
          { name: "category", value: "security" },
          { name: "template", value: input.template },
        ],
      },
      { idempotencyKey: `cf-email:${input.dedupeKey}` },
    );
    await deps.store.finishEmailJob(job.id, workerId, {
      status: "SENT",
      providerMessageId: res.providerMessageId,
      sentAt: deps.now(),
      lastError: null,
    });
    deps.log.info("email.security.sent", { template: input.template, jobId: job.id, to: maskEmail(input.to) });
    return true;
  } catch (err) {
    const message = sanitizeError(err);
    await deps.store.finishEmailJob(job.id, workerId, { status: "FAILED", lastError: message });
    deps.log.error("email.security.failed", { template: input.template, jobId: job.id, error: message });
    return false;
  }
}
