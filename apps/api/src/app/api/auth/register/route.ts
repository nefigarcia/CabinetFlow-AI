import { NextRequest } from "next/server";
import { registerRequestSchema } from "@woodcraft/shared";
import { ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { startEmailRegistration } from "@/lib/account/registration";
import { noStore, parseJson } from "@/lib/account/route-helpers";
import { clientIp } from "@/lib/account/session";

// POST /api/auth/register
//
// Starts a VERIFIED registration: stores a pending registration (hashed
// password, no org, no user, no tokens) and emails a 6-digit code. The
// response is identical whether or not the email already has an account.
// The account is created by POST /api/auth/verify-email.

export async function POST(req: NextRequest): Promise<Response> {
  return withAccountErrors(async () => {
    const input = await parseJson(req, registerRequestSchema);
    const result = await startEmailRegistration(getAccountDeps(), input, clientIp(req));
    return noStore(ok(result, 202));
  });
}
