import { NextRequest } from "next/server";
import { ok } from "@/lib/errors";
import { loginSchema } from "@/lib/validate";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { loginWithPassword } from "@/lib/account/login";
import { noStore, parseJson } from "@/lib/account/route-helpers";
import { clientIp } from "@/lib/account/session";

// POST /api/auth/login — unchanged AuthResponse. Historical (unverified)
// accounts keep signing in; Google-only accounts (no password) get the
// same generic "Invalid email or password" as any other failure.

export async function POST(req: NextRequest): Promise<Response> {
  return withAccountErrors(async () => {
    const input = await parseJson(req, loginSchema);
    const result = await loginWithPassword(getAccountDeps(), input, clientIp(req));
    return noStore(ok(result));
  });
}
