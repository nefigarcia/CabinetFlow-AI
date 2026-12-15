import { NextRequest } from "next/server";
import { Resend } from "resend";
import { apiError, ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { applyResendEvent, type VerifiedWebhookEvent } from "@/lib/email/webhook";
import { log } from "@/lib/log";
import { getResendWebhookSecret } from "@/lib/server-config";

// POST /api/webhooks/resend — Resend delivery events.
// Authenticity: the official `resend.webhooks.verify` (Svix / Standard
// Webhooks HMAC) over the RAW request body + id/timestamp/signature
// headers, with its built-in timestamp tolerance against replay. Any
// failure → 401 and nothing is processed.

export const dynamic = "force-dynamic";

function header(req: NextRequest, name: string): string | null {
  return req.headers.get(`svix-${name}`) ?? req.headers.get(`webhook-${name}`);
}

export async function POST(req: NextRequest): Promise<Response> {
  const secret = getResendWebhookSecret();
  if (!secret) {
    log.error("email.webhook.unconfigured", {});
    return apiError("Webhook not configured", 503, "NOT_CONFIGURED");
  }

  const raw = await req.text();
  const id = header(req, "id");
  const timestamp = header(req, "timestamp");
  const signature = header(req, "signature");
  if (!id || !timestamp || !signature) return apiError("Invalid signature", 401, "WEBHOOK_INVALID");

  let event: VerifiedWebhookEvent;
  try {
    // `verify` needs no API key; the client is only a carrier for it.
    const resend = new Resend(process.env.RESEND_API_KEY || "re_unused");
    event = resend.webhooks.verify({
      payload: raw,
      headers: { id, timestamp, signature },
      webhookSecret: secret,
    }) as unknown as VerifiedWebhookEvent;
  } catch {
    log.warn("email.webhook.bad_signature", {});
    return apiError("Invalid signature", 401, "WEBHOOK_INVALID");
  }

  return withAccountErrors(async () => {
    const result = await applyResendEvent(getAccountDeps(), id, event);
    return ok({ received: true, duplicate: result.duplicate });
  });
}
