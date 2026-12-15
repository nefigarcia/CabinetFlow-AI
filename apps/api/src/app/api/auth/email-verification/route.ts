import { NextRequest } from "next/server";
import { ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { sendAccountVerificationCode } from "@/lib/account/account-email";
import { noStore } from "@/lib/account/route-helpers";
import { requireActiveSession } from "@/lib/account/session";

// POST /api/auth/email-verification — AUTHENTICATED. Emails a code to the
// signed-in user's own address (historical / invited accounts verifying
// from the dashboard banner). Address comes from the DB, never the client.

export async function POST(req: NextRequest): Promise<Response> {
  return withAccountErrors(async () => {
    const deps = getAccountDeps();
    const user = await requireActiveSession(deps, req);
    return noStore(ok(await sendAccountVerificationCode(deps, user)));
  });
}
