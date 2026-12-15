import { NextRequest } from "next/server";
import { accountEmailCodeRequestSchema } from "@woodcraft/shared";
import { ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { confirmAccountEmail } from "@/lib/account/account-email";
import { noStore, parseJson } from "@/lib/account/route-helpers";
import { requireActiveSession } from "@/lib/account/session";

// POST /api/auth/email-verification/confirm — AUTHENTICATED. Marks the
// signed-in user's email verified when the code matches.

export async function POST(req: NextRequest): Promise<Response> {
  return withAccountErrors(async () => {
    const deps = getAccountDeps();
    const user = await requireActiveSession(deps, req);
    const { code } = await parseJson(req, accountEmailCodeRequestSchema);
    await confirmAccountEmail(deps, user, code);
    return noStore(ok({ emailVerified: true }));
  });
}
