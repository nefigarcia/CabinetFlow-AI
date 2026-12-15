import { NextRequest } from "next/server";
import { resetPasswordRequestSchema } from "@woodcraft/shared";
import { ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { resetPassword } from "@/lib/account/password-reset";
import { noStore, parseJson } from "@/lib/account/route-helpers";
import { clientIp } from "@/lib/account/session";

// POST /api/auth/reset-password — consumes a single-use reset token (POST
// only; nothing is consumed on GET), sets the password, revokes every
// session and emails a "password changed" confirmation.

export async function POST(req: NextRequest): Promise<Response> {
  return withAccountErrors(async () => {
    const input = await parseJson(req, resetPasswordRequestSchema);
    await resetPassword(getAccountDeps(), input, clientIp(req));
    return noStore(ok({ message: "Your password has been updated. Please sign in." }));
  });
}
