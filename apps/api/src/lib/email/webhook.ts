import {
  deliveryStatusFromEventType,
  isPermanentBounce,
  nextDeliveryStatus,
  normalizeEmail,
  type DeliveryStatus,
} from "@woodcraft/shared";
import type { AccountDeps } from "@/lib/account/deps";
import { AccountError } from "@/lib/account/errors";

// Resend delivery webhooks. Signature verification happens in the route
// (official `resend.webhooks.verify` over the RAW body); this module
// applies an already-verified event idempotently:
//   · duplicate deliveries (same webhook message id) are ignored;
//   · the job's delivery status only moves forward (out-of-order safe);
//   · hard bounces and complaints suppress future onboarding email and
//     cancel anything still scheduled for that recipient.

export interface VerifiedWebhookEvent {
  type: string;
  created_at?: string;
  data?: {
    email_id?: string;
    to?: string[] | string;
    bounce?: { type?: string; subType?: string };
    failed?: { reason?: string };
    suppressed?: { type?: string };
  };
}

export async function applyResendEvent(
  deps: Pick<AccountDeps, "store" | "now" | "log">,
  providerEventId: string,
  event: VerifiedWebhookEvent,
): Promise<{ duplicate: boolean; status: DeliveryStatus | null }> {
  if (!providerEventId) throw new AccountError("WEBHOOK_INVALID", 400, "Missing event id");
  if (await deps.store.emailEventExists(providerEventId)) return { duplicate: true, status: null };

  const status = deliveryStatusFromEventType(event.type);
  const messageId = event.data?.email_id ?? null;
  const job = messageId ? await deps.store.findEmailJobByProviderMessageId(messageId) : null;
  const toRaw = Array.isArray(event.data?.to) ? event.data?.to[0] : event.data?.to;
  const recipient = toRaw ? normalizeEmail(toRaw) : job?.toEmail ? normalizeEmail(job.toEmail) : null;
  const occurredAt = event.created_at && !Number.isNaN(Date.parse(event.created_at)) ? new Date(event.created_at) : deps.now();

  // Forward-only status update with compare-and-set (bounded retries if a
  // concurrent webhook changed it between read and write).
  if (status && job) {
    let current = job.deliveryStatus as DeliveryStatus | null;
    for (let i = 0; i < 3; i++) {
      const next = nextDeliveryStatus(current, status);
      if (!next) break;
      if (await deps.store.setDeliveryStatus(job.id, current, next, occurredAt)) break;
      current = ((await deps.store.findEmailJob(job.id))?.deliveryStatus ?? null) as DeliveryStatus | null;
    }
  }

  let detail: string | null = null;
  if (event.type === "email.bounced") {
    const permanent = isPermanentBounce(event.data?.bounce);
    detail = `${permanent ? "permanent" : "transient"}:${event.data?.bounce?.subType ?? ""}`.slice(0, 255);
    if (permanent && recipient) await suppress(deps, recipient, "hard_bounce", job?.userId ?? null);
  } else if (event.type === "email.complained") {
    detail = "complaint";
    if (recipient) await suppress(deps, recipient, "complaint", job?.userId ?? null);
  } else if (event.type === "email.suppressed") {
    detail = `provider_suppressed:${event.data?.suppressed?.type ?? ""}`.slice(0, 255);
    if (recipient) await suppress(deps, recipient, "hard_bounce", job?.userId ?? null);
  } else if (event.type === "email.failed") {
    detail = (event.data?.failed?.reason ?? "failed").slice(0, 255);
  }

  // Recorded last: if anything above throws, the provider retries and the
  // (idempotent) processing runs again instead of being skipped.
  const inserted = await deps.store.insertEmailEvent({
    providerEventId,
    type: event.type.slice(0, 48),
    providerMessageId: messageId,
    emailJobId: job?.id ?? null,
    email: recipient,
    detail,
    occurredAt,
  });
  deps.log.info("email.webhook", { type: event.type, jobId: job?.id ?? null, duplicate: !inserted });
  return { duplicate: !inserted, status };
}

async function suppress(
  deps: Pick<AccountDeps, "store" | "now">,
  email: string,
  reason: "hard_bounce" | "complaint",
  userId: string | null,
): Promise<void> {
  await deps.store.upsertSuppression(email, reason);
  if (userId) {
    if (reason === "complaint") await deps.store.setOnboardingOptOut(userId, deps.now());
    await deps.store.cancelScheduledOnboardingJobs(userId, `suppressed:${reason}`);
  }
}
