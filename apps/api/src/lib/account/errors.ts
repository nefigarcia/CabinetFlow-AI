import { apiError } from "@/lib/errors";

// Typed failure for account flows. Routes convert it with `accountErrorResponse`
// into the existing `{ error, code }` JSON shape the web client already parses.

export class AccountError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
    public readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "AccountError";
  }
}

export function accountErrorResponse(err: unknown): Response {
  if (err instanceof AccountError) {
    const headers: Record<string, string> = {};
    const retry = err.extra["retryAfterSeconds"];
    if (typeof retry === "number") headers["Retry-After"] = String(retry);
    return Response.json({ error: err.message, code: err.code, ...err.extra }, { status: err.status, headers });
  }
  throw err;
}

/** Wraps a route body: AccountErrors become JSON responses; anything else
 *  is logged by Next and surfaces as a 500 (no internals leaked). */
export async function withAccountErrors(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof AccountError) return accountErrorResponse(err);
    const name = (err as Error)?.name;
    // ConfigError messages name a missing variable — never a value.
    const detail = name === "ConfigError" ? (err as Error).message : undefined;
    console.error(JSON.stringify({ level: "error", event: "account.unhandled", name, detail }));
    return apiError("Something went wrong. Please try again.", 500, "INTERNAL_ERROR");
  }
}

export const tooManyRequests = (retryAfterSeconds: number) =>
  new AccountError("RATE_LIMITED", 429, "Too many attempts. Please wait and try again.", { retryAfterSeconds });
