import { NextRequest } from "next/server";
import { apiError, ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { safeEqualString } from "@/lib/account/crypto";
import { processEmailQueue } from "@/lib/email/worker";
import { log, sanitizeError } from "@/lib/log";
import { emailWorkerAllowed, getCronSecret } from "@/lib/server-config";

// /api/cron/process-emails — processes due email jobs + purges expired
// account data. Authorization: `Authorization: Bearer <CRON_SECRET>`
// (Vercel Cron sends exactly this when CRON_SECRET is set on the project;
// the Hostinger VPS scheduler sends the same header). Public in the JWT
// middleware sense only; without the secret it always returns 401.
// GET for Vercel Cron, POST for external schedulers.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function handle(req: NextRequest): Promise<Response> {
  const secret = getCronSecret();
  if (!secret) {
    log.error("email.cron.unconfigured", {});
    return apiError("Cron not configured", 503, "NOT_CONFIGURED");
  }
  const header = req.headers.get("authorization") ?? "";
  if (!safeEqualString(header, `Bearer ${secret}`)) return apiError("Unauthorized", 401, "UNAUTHORIZED");

  if (!emailWorkerAllowed()) {
    return apiError(
      "Email worker disabled outside production (set EMAIL_WORKER_ALLOW_NON_PRODUCTION=true against a disposable database)",
      409,
      "WORKER_DISABLED",
    );
  }

  const batch = Number(req.nextUrl.searchParams.get("batch") ?? "") || undefined;
  try {
    const deps = getAccountDeps();
    const summary = await processEmailQueue(deps, { batchSize: batch });
    const purged = await deps.store.purgeExpiredAccountData(deps.now());
    return ok({ ok: true, ...summary, purged });
  } catch (err) {
    log.error("email.cron.failed", { error: sanitizeError(err) });
    return apiError("Worker run failed", 500, "WORKER_FAILED");
  }
}

export const GET = handle;
export const POST = handle;
