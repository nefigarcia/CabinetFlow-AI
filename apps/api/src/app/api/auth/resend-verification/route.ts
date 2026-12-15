import { NextRequest } from "next/server";
import { resendVerificationRequestSchema } from "@woodcraft/shared";
import { ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { resendRegistrationCode } from "@/lib/account/registration";
import { noStore, parseJson } from "@/lib/account/route-helpers";
import { clientIp } from "@/lib/account/session";

// POST /api/auth/resend-verification — new code for a pending registration
// (60s cooldown, per-registration hourly cap, IP + email limits). The new
// code invalidates every previous one.

export async function POST(req: NextRequest): Promise<Response> {
  return withAccountErrors(async () => {
    const { registrationToken } = await parseJson(req, resendVerificationRequestSchema);
    const result = await resendRegistrationCode(getAccountDeps(), registrationToken, clientIp(req));
    return noStore(ok(result));
  });
}
