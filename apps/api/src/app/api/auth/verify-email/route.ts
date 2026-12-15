import { NextRequest } from "next/server";
import { verifyEmailRequestSchema } from "@woodcraft/shared";
import { ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { verifyEmailRegistration } from "@/lib/account/registration";
import { noStore, parseJson } from "@/lib/account/route-helpers";
import { clientIp } from "@/lib/account/session";

// POST /api/auth/verify-email
//
// Consumes the code and creates Organization + owner User exactly once,
// then returns the standard AuthResponse (+ isNewAccount: true).

export async function POST(req: NextRequest): Promise<Response> {
  return withAccountErrors(async () => {
    const input = await parseJson(req, verifyEmailRequestSchema);
    const result = await verifyEmailRegistration(getAccountDeps(), input, clientIp(req));
    return noStore(ok(result, 201));
  });
}
