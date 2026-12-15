import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";

// EXACT matches only — a prefix match would make e.g. `/api/auth/google/link`
// (authenticated) public by accident. Cron and webhook routes are public
// here because they carry their own authorization (CRON_SECRET bearer,
// Resend signature); /api/email/unsubscribe requires a signed token.
const PUBLIC_PATHS = new Set([
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/refresh",
  "/api/auth/verify-email",
  "/api/auth/resend-verification",
  "/api/auth/google",
  "/api/auth/google/nonce",
  "/api/auth/google/complete",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  "/api/email/unsubscribe",
  "/api/webhooks/resend",
  "/api/cron/process-emails",
  "/api/health",
]);

const IDENTITY_HEADERS = ["x-user-id", "x-org-id", "x-user-role", "x-user-email", "x-session-version"];

export function isPublicPath(pathname: string): boolean {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return PUBLIC_PATHS.has(normalized);
}

const CORS_ORIGIN = process.env.CORS_ORIGIN ?? "http://localhost:3000";

// Encode the secret once at module load — Edge runtime has TextEncoder.
const accessKey = new TextEncoder().encode(
  process.env.JWT_ACCESS_SECRET ?? ""
);

function applyCors(res: NextResponse): NextResponse {
  res.headers.set("Access-Control-Allow-Origin", CORS_ORIGIN);
  res.headers.set("Access-Control-Allow-Credentials", "true");
  res.headers.set("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.headers.set("Access-Control-Allow-Headers", "Content-Type,Authorization");
  return res;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (request.method === "OPTIONS") {
    return applyCors(new NextResponse(null, { status: 204 }));
  }

  if (!pathname.startsWith("/api/")) return applyCors(NextResponse.next());

  if (isPublicPath(pathname)) {
    // Never let a caller smuggle identity headers into a public route.
    const headers = new Headers(request.headers);
    for (const h of IDENTITY_HEADERS) headers.delete(h);
    return applyCors(NextResponse.next({ request: { headers } }));
  }

  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return applyCors(
      NextResponse.json({ error: "Missing authorization header" }, { status: 401 })
    );
  }

  const token = authHeader.slice(7);

  try {
    const { payload } = await jwtVerify(token, accessKey);

    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-user-id", payload["userId"] as string);
    requestHeaders.set("x-org-id", payload["orgId"] as string);
    requestHeaders.set("x-user-role", payload["role"] as string);
    requestHeaders.set("x-user-email", payload["email"] as string);
    // Session version (migration 0006). Legacy tokens without the claim
    // are version 0, matching users.session_version's default.
    const sv = payload["sv"];
    requestHeaders.set("x-session-version", String(typeof sv === "number" ? sv : 0));

    return applyCors(NextResponse.next({ request: { headers: requestHeaders } }));
  } catch {
    return applyCors(
      NextResponse.json(
        { error: "Invalid or expired token", code: "TOKEN_INVALID" },
        { status: 401 }
      )
    );
  }
}

export const config = {
  matcher: "/api/:path*",
};
