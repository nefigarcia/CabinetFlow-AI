import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { isPublicPath, middleware } from "@/middleware";
import { signAccessToken } from "@/lib/auth";
import { safeEqualString } from "../crypto";

describe("API middleware public paths", () => {
  it("uses exact matching for public routes", () => {
    for (const p of [
      "/api/auth/login",
      "/api/auth/register",
      "/api/auth/verify-email",
      "/api/auth/google",
      "/api/auth/google/complete",
      "/api/auth/forgot-password",
      "/api/auth/reset-password",
      "/api/webhooks/resend",
      "/api/cron/process-emails",
      "/api/auth/login/",
    ]) {
      expect(isPublicPath(p)).toBe(true);
    }
    for (const p of [
      "/api/auth/google/link", // authenticated linking
      "/api/auth/registerx",
      "/api/auth/login/../../projects",
      "/api/auth/email-verification",
      "/api/activity",
      "/api/admin/retention",
      "/api/projects",
    ]) {
      expect(isPublicPath(p)).toBe(false);
    }
  });

  it("strips smuggled identity headers on public routes", async () => {
    const req = new NextRequest("https://api.test/api/auth/forgot-password", {
      method: "POST",
      headers: { "x-user-id": "victim", "x-org-id": "org", "x-session-version": "9" },
    });
    const res = await middleware(req);
    // NextResponse.next({ request: { headers } }) encodes overrides here.
    const overridden = res.headers.get("x-middleware-override-headers") ?? "";
    expect(overridden).not.toContain("x-user-id");
    expect(res.headers.get("x-middleware-request-x-user-id")).toBeNull();
  });

  it("forwards the session version from the token (legacy tokens → 0)", async () => {
    const legacy = await signAccessToken({ userId: "u1", orgId: "o1", role: "owner", email: "a@b.c" });
    const current = await signAccessToken({ userId: "u1", orgId: "o1", role: "owner", email: "a@b.c", sv: 3 });
    const call = (t: string) =>
      middleware(new NextRequest("https://api.test/api/activity", { method: "POST", headers: { authorization: `Bearer ${t}` } }));
    expect((await call(legacy)).headers.get("x-middleware-request-x-session-version")).toBe("0");
    expect((await call(current)).headers.get("x-middleware-request-x-session-version")).toBe("3");
  });

  it("still requires a token for authenticated routes", async () => {
    const res = await middleware(new NextRequest("https://api.test/api/auth/google/link", { method: "POST" }));
    expect(res.status).toBe(401);
  });
});

describe("cron authorization helper", () => {
  it("compares bearer secrets exactly", () => {
    expect(safeEqualString("Bearer abc", "Bearer abc")).toBe(true);
    expect(safeEqualString("Bearer abc", "Bearer abd")).toBe(false);
    expect(safeEqualString("Bearer ab", "Bearer abc")).toBe(false);
  });
});
