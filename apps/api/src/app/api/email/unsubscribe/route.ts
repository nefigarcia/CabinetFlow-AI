import { NextRequest } from "next/server";
import { ok } from "@/lib/errors";
import { getAccountDeps } from "@/lib/account/deps";
import { AccountError, withAccountErrors } from "@/lib/account/errors";
import { readUnsubscribeToken } from "@/lib/email/unsubscribe";

// POST /api/email/unsubscribe — opts a user out of NONESSENTIAL onboarding
// email. Accepts:
//   · RFC 8058 one-click: POST ?token=…  body "List-Unsubscribe=One-Click"
//     (sent by Gmail / Yahoo / Apple Mail from the List-Unsubscribe header);
//   · the /unsubscribe confirmation page: POST JSON { token }.
// There is intentionally NO GET handler: link scanners that prefetch URLs
// can never unsubscribe anyone. Security emails are unaffected.

async function readToken(req: NextRequest): Promise<string | null> {
  const fromQuery = req.nextUrl.searchParams.get("token");
  if (fromQuery) return fromQuery;
  const type = req.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await req.json().catch(() => null)) as { token?: unknown } | null;
    return typeof body?.token === "string" ? body.token : null;
  }
  return null;
}

export async function POST(req: NextRequest): Promise<Response> {
  return withAccountErrors(async () => {
    const deps = getAccountDeps();
    const token = await readToken(req);
    const userId = token && token.length <= 500 ? readUnsubscribeToken(deps.secret, token) : null;
    if (!userId) throw new AccountError("UNSUBSCRIBE_INVALID", 400, "This unsubscribe link is invalid.");
    const user = await deps.store.findUserById(userId);
    if (user) {
      await deps.store.setOnboardingOptOut(user.id, deps.now());
      await deps.store.cancelScheduledOnboardingJobs(user.id, "unsubscribed");
      deps.log.info("email.unsubscribed", { userId: user.id });
    }
    // Same answer for deleted users — nothing left to send to.
    return ok({ unsubscribed: true });
  });
}
