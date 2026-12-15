import { ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { withAccountErrors } from "@/lib/account/errors";
import { issueGoogleNonce } from "@/lib/account/google-verifier";
import { noStore } from "@/lib/account/route-helpers";

// POST /api/auth/google/nonce — fresh { nonce, nonceToken } for one Google
// Identity Services sign-in. The nonce goes to Google; the signed
// nonceToken comes back with the credential. POST so it's never cached.

export async function POST(): Promise<Response> {
  return withAccountErrors(async () => {
    const deps = getAccountDeps();
    return noStore(ok(issueGoogleNonce(deps.secret, deps.now())));
  });
}
