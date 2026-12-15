import { NextRequest } from "next/server";
import { googleCredentialRequestSchema } from "@woodcraft/shared";
import { ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { startGoogleSignIn } from "@/lib/account/google";
import { noStore, parseJson } from "@/lib/account/route-helpers";
import { clientIp } from "@/lib/account/session";

// POST /api/auth/google — verifies a Google ID token server-side and
// returns `signed_in` (linked identity), `needs_profile` (new account —
// complete via /api/auth/google/complete) or `link_required` (an account
// with this email exists; never linked automatically).

export async function POST(req: NextRequest): Promise<Response> {
  return withAccountErrors(async () => {
    const input = await parseJson(req, googleCredentialRequestSchema);
    return noStore(ok(await startGoogleSignIn(getAccountDeps(), input, clientIp(req))));
  });
}
