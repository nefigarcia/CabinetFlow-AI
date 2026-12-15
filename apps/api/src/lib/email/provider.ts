import { Resend } from "resend";
import { maskEmail } from "@woodcraft/shared";
import {
  getDevRecipientAllowlist,
  getEmailDeliveryMode,
  getEmailFrom,
  getEmailReplyTo,
  getResendApiKey,
} from "@/lib/server-config";
import { log } from "@/lib/log";

// Email transport seam. Account + worker code depends on `EmailProvider`
// only, so tests inject a fake and nothing in this repo's test suite can
// reach Resend.

export interface OutgoingEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Extra headers (List-Unsubscribe, etc.). */
  headers?: Record<string, string>;
  /** Non-PII tags for provider-side filtering (template name, category). */
  tags?: { name: string; value: string }[];
}

export interface SendResult {
  providerMessageId: string;
}

/** Thrown by providers. `retryable` drives the worker's backoff. */
export class EmailSendError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
  ) {
    super(message);
    this.name = "EmailSendError";
  }
}

export interface EmailProvider {
  send(email: OutgoingEmail, opts: { idempotencyKey: string }): Promise<SendResult>;
}

// Resend API error names that will never succeed on retry.
const PERMANENT_ERRORS = new Set([
  "validation_error",
  "missing_required_field",
  "invalid_from_address",
  "invalid_to_address",
  "invalid_parameter",
  "invalid_attachment",
  "restricted_api_key",
  "invalid_api_key",
  "missing_api_key",
  "not_found",
  "method_not_allowed",
  "invalid_idempotency_key",
  "invalid_idempotent_request",
]);

export class ResendEmailProvider implements EmailProvider {
  private client: Resend;

  constructor(
    apiKey: string,
    private readonly from: string,
    private readonly replyTo: string | undefined,
  ) {
    this.client = new Resend(apiKey);
  }

  async send(email: OutgoingEmail, opts: { idempotencyKey: string }): Promise<SendResult> {
    let res: Awaited<ReturnType<Resend["emails"]["send"]>>;
    try {
      res = await this.client.emails.send(
        {
          from: this.from,
          to: [email.to],
          subject: email.subject,
          html: email.html,
          text: email.text,
          ...(this.replyTo ? { replyTo: this.replyTo } : {}),
          ...(email.headers ? { headers: email.headers } : {}),
          ...(email.tags ? { tags: email.tags } : {}),
        },
        { idempotencyKey: opts.idempotencyKey },
      );
    } catch (err) {
      // Network failure / timeout — the provider may or may not have
      // accepted the message; a retry reuses the idempotency key.
      throw new EmailSendError(err instanceof Error ? err.message : "Network error", true);
    }
    if (res.error) {
      const name = String((res.error as { name?: string }).name ?? "");
      throw new EmailSendError(`${name}: ${res.error.message}`, !PERMANENT_ERRORS.has(name));
    }
    if (!res.data?.id) throw new EmailSendError("Provider returned no message id", true);
    return { providerMessageId: res.data.id };
  }
}

/** Development transport: writes each message to a local outbox folder
 *  (OS temp dir) so a developer can read verification codes, and logs only
 *  the template + masked recipient. Never used in production. */
export class DevOutboxEmailProvider implements EmailProvider {
  async send(email: OutgoingEmail, opts: { idempotencyKey: string }): Promise<SendResult> {
    const { mkdir, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = join(tmpdir(), "cabinetflow-outbox");
    await mkdir(dir, { recursive: true });
    const id = `dev_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const safeKey = opts.idempotencyKey.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 60);
    await writeFile(join(dir, `${id}_${safeKey}.txt`), `To: ${email.to}\nSubject: ${email.subject}\n\n${email.text}`);
    await writeFile(join(dir, `${id}_${safeKey}.html`), email.html);
    log.info("email.dev_outbox", { to: maskEmail(email.to), outbox: dir });
    return { providerMessageId: id };
  }
}

/** Guards a non-production Resend transport with a recipient allowlist. */
class AllowlistedProvider implements EmailProvider {
  constructor(
    private readonly inner: EmailProvider,
    private readonly allow: string[],
  ) {}

  async send(email: OutgoingEmail, opts: { idempotencyKey: string }): Promise<SendResult> {
    const to = email.to.toLowerCase();
    const ok = this.allow.some((a) => (a.startsWith("@") ? to.endsWith(a) : to === a));
    if (!ok) throw new EmailSendError("Recipient not in EMAIL_DEV_ALLOWED_RECIPIENTS", false);
    return this.inner.send(email, opts);
  }
}

let cached: EmailProvider | null = null;

export function getEmailProvider(): EmailProvider {
  if (cached) return cached;
  const mode = getEmailDeliveryMode();
  if (mode === "log") {
    cached = new DevOutboxEmailProvider();
    return cached;
  }
  const key = getResendApiKey();
  if (!key) throw new EmailSendError("RESEND_API_KEY is not configured", false);
  const resend = new ResendEmailProvider(key, getEmailFrom(), getEmailReplyTo());
  cached =
    process.env.NODE_ENV === "production" ? resend : new AllowlistedProvider(resend, getDevRecipientAllowlist());
  return cached;
}
