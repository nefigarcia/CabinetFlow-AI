import { NextRequest } from "next/server";
import { ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { requireActiveSession, toAuthUser } from "@/lib/account/session";

// Never prerendered: the build must not execute this handler (or touch a DB).
export const dynamic = "force-dynamic";

// Middleware verifies the access token; this route also enforces the
// session version so a session revoked by a password reset is rejected.

export async function GET(req: NextRequest) {
  return withAccountErrors(async () => {
    const deps = getAccountDeps();
    const user = await requireActiveSession(deps, req);
    const googleLinked = await deps.store.hasIdentity(user.id, "google");

    // isPlatformAdmin is server-derived — the client uses it only to
    // decide whether to surface admin controls. Every SYSTEM write path
    // re-checks the same predicate independently.
    return ok({
      user: {
        ...toAuthUser(user),
        lastLoginAt: user.lastLoginAt,
        createdAt: user.createdAt,
        hasPassword: user.passwordHash !== null,
        googleLinked,
        org: user.org,
      },
    });
  });
}
