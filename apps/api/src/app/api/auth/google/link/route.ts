import { NextRequest } from "next/server";
import { googleCredentialRequestSchema } from "@woodcraft/shared";
import { ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { linkGoogleToUser } from "@/lib/account/google";
import { noStore, parseJson } from "@/lib/account/route-helpers";
import { requireActiveSession } from "@/lib/account/session";

// POST /api/auth/google/link — AUTHENTICATED (not a public path). Links a
// Google identity to the signed-in user; the session proves ownership of
// the CabinetFlow account, the fresh Google credential proves ownership of
// the Google account.

export async function POST(req: NextRequest): Promise<Response> {
  return withAccountErrors(async () => {
    const deps = getAccountDeps();
    const user = await requireActiveSession(deps, req);
    const input = await parseJson(req, googleCredentialRequestSchema);
    return noStore(ok(await linkGoogleToUser(deps, user.id, input)));
  });
}
