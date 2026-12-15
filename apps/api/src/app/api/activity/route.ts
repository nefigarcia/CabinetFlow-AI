import { NextRequest } from "next/server";
import { activityRequestSchema } from "@woodcraft/shared";
import { ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { recordActivity } from "@/lib/account/account-email";
import { noStore, parseJson } from "@/lib/account/route-helpers";
import { requireActiveSession } from "@/lib/account/session";

// POST /api/activity — AUTHENTICATED product-activity heartbeat sent by the
// web app on load / focus and on a few milestones. Updates lastActiveAt
// (throttled) and per-day activity for retention. Also enforces the session
// version, so a session revoked by a password reset is signed out here.

export async function POST(req: NextRequest): Promise<Response> {
  return withAccountErrors(async () => {
    const deps = getAccountDeps();
    const user = await requireActiveSession(deps, req);
    const input = await parseJson(req, activityRequestSchema);
    await recordActivity(deps, user, input);
    return noStore(ok({ emailVerified: user.emailVerifiedAt !== null }));
  });
}
