import type { NextRequest } from "next/server";
import type { z } from "zod";
import { AccountError } from "./errors";

/** Parses + validates a JSON body with a Zod schema, throwing the
 *  existing 400 / 422 error shapes as AccountErrors. */
export async function parseJson<T>(req: NextRequest, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<T> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new AccountError("INVALID_JSON", 400, "Invalid JSON body");
  }
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new AccountError("VALIDATION_ERROR", 422, result.error.errors[0]?.message ?? "Validation error");
  }
  return result.data;
}

/** Security headers for account responses (no caching of tokens). */
export function noStore(res: Response): Response {
  res.headers.set("Cache-Control", "no-store");
  return res;
}
