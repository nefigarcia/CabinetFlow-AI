import { NextRequest } from "next/server";
import { googleCompleteRequestSchema } from "@woodcraft/shared";
import { ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { completeGoogleRegistration } from "@/lib/account/google";
import { noStore, parseJson } from "@/lib/account/route-helpers";
import { clientIp } from "@/lib/account/session";

// POST /api/auth/google/complete — creates the organization + owner for a
// new Google sign-up (exactly once). Requires the emailed code when Google
// isn't authoritative for the mailbox.

export async function POST(req: NextRequest): Promise<Response> {
  return withAccountErrors(async () => {
    const input = await parseJson(req, googleCompleteRequestSchema);
    const result = await completeGoogleRegistration(getAccountDeps(), input, clientIp(req));
    return noStore(ok(result, 201));
  });
}
