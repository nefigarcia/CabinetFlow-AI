import { NextRequest } from "next/server";
import { ok } from "@/lib/errors";
import { refreshSchema } from "@/lib/validate";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { refreshSession } from "@/lib/account/login";
import { noStore, parseJson } from "@/lib/account/route-helpers";

// POST /api/auth/refresh — rotation as before; additionally refuses tokens
// whose session version predates a password reset. Deliberately does NOT
// count as product activity (lastActiveAt is untouched).

export async function POST(req: NextRequest): Promise<Response> {
  return withAccountErrors(async () => {
    const { refreshToken } = await parseJson(req, refreshSchema);
    return noStore(ok(await refreshSession(getAccountDeps(), refreshToken)));
  });
}
