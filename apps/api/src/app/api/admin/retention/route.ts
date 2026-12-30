import { NextRequest } from "next/server";
import { apiError, ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { buildAdminRetentionReport } from "@/lib/account/admin-report";
import { noStore } from "@/lib/account/route-helpers";
import { requireActiveSession } from "@/lib/account/session";
import { isPlatformAdmin } from "@/lib/scenePlatformAdmin";
import type { UserRole } from "@woodcraft/shared";

// GET /api/admin/retention?days=30 — internal registration / retention /
// email report across ALL organizations. Platform admins only (the same
// isPlatformAdmin predicate that guards SYSTEM scene assets), evaluated
// against the database row, not token claims. Contains aggregates only.

// Never prerendered: the build must not execute this handler (or touch a DB).
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  return withAccountErrors(async () => {
    const deps = getAccountDeps();
    const user = await requireActiveSession(deps, req);
    if (!isPlatformAdmin({ role: user.role as UserRole, email: user.email })) {
      return apiError("Forbidden", 403, "FORBIDDEN");
    }
    const days = Math.min(180, Math.max(1, Number(req.nextUrl.searchParams.get("days") ?? 30) || 30));
    return noStore(ok(await buildAdminRetentionReport(deps.now(), days)));
  });
}
