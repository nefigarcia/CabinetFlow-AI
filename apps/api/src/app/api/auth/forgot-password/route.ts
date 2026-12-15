import { NextRequest } from "next/server";
import { forgotPasswordRequestSchema } from "@woodcraft/shared";
import { ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { requestPasswordReset } from "@/lib/account/password-reset";
import { noStore, parseJson } from "@/lib/account/route-helpers";
import { clientIp } from "@/lib/account/session";

const NEUTRAL_MESSAGE =
  "If an account exists for that email, we've sent instructions to reset your password.";

// POST /api/auth/forgot-password — always the same neutral 200 response.

export async function POST(req: NextRequest): Promise<Response> {
  return withAccountErrors(async () => {
    const { email } = await parseJson(req, forgotPasswordRequestSchema);
    await requestPasswordReset(getAccountDeps(), email, clientIp(req));
    return noStore(ok({ message: NEUTRAL_MESSAGE }));
  });
}
