import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { hashToken, verifyAccessToken } from "@/lib/auth";
import { loginWithPassword, refreshSession } from "../login";
import { requestPasswordReset, resetPassword } from "../password-reset";
import { requireActiveSession } from "../session";
import { AccountError } from "../errors";
import { createHarness, MIN } from "@/test/harness";

const IP = "203.0.113.9";

async function code(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(AccountError);
  return (err as AccountError).code;
}

function resetTokenFrom(text: string): string {
  const m = text.match(/reset-password#token=([A-Za-z0-9_-]+)/);
  if (!m) throw new Error("no reset link");
  return m[1]!;
}

function authedRequest(userId: string, sv: number) {
  return new NextRequest("https://api.test/api/auth/me", {
    headers: { "x-user-id": userId, "x-session-version": String(sv) },
  });
}

describe("password login", () => {
  it("signs in an existing user with the unchanged AuthResponse shape (+ sv claim)", async () => {
    const h = createHarness();
    h.store.seedUser({ email: "owner@shop.com", passwordHash: "hashed:secret123", emailVerifiedAt: new Date() });
    const res = await loginWithPassword(h.deps, { email: " Owner@Shop.com ", password: "secret123" }, IP);
    expect(Object.keys(res).sort()).toEqual(["accessToken", "org", "refreshToken", "user"]);
    expect(res.user.emailVerified).toBe(true);
    expect((await verifyAccessToken(res.accessToken)).sv).toBe(0);
    expect(h.store.users[0]!.lastLoginAt).toEqual(h.clock.now);
  });

  it("keeps historical (unverified, pre-migration) accounts able to sign in", async () => {
    const h = createHarness();
    h.store.seedUser({ email: "Legacy.User@Shop.com", passwordHash: "hashed:oldpass1" }); // mixed-case legacy row
    const res = await loginWithPassword(h.deps, { email: "legacy.user@shop.com", password: "oldpass1" }, IP);
    expect(res.user.emailVerified).toBe(false);
    expect(h.store.users[0]!.onboardingEmailsEnrolledAt).toBeNull(); // never auto-enrolled
  });

  it("rejects password login for Google-only accounts (NULL hash) without errors or bypass", async () => {
    const h = createHarness();
    h.store.seedUser({ email: "g@gmail.com", passwordHash: null, signupMethod: "google" });
    let compared = 0;
    const original = h.deps.hasher.compare;
    h.deps.hasher.compare = async (p, hash) => {
      compared++;
      return original(p, hash);
    };
    expect(await code(loginWithPassword(h.deps, { email: "g@gmail.com", password: "\u0000dummy" }, IP))).toBe("INVALID_CREDENTIALS");
    expect(await code(loginWithPassword(h.deps, { email: "g@gmail.com", password: "" }, IP))).toBe("INVALID_CREDENTIALS");
    expect(compared).toBe(2); // constant work, against the dummy hash
  });

  it("returns the same error for unknown emails and wrong passwords", async () => {
    const h = createHarness();
    h.store.seedUser({ email: "a@shop.com", passwordHash: "hashed:right" });
    expect(await code(loginWithPassword(h.deps, { email: "a@shop.com", password: "wrong" }, IP))).toBe("INVALID_CREDENTIALS");
    expect(await code(loginWithPassword(h.deps, { email: "nobody@shop.com", password: "x" }, IP))).toBe("INVALID_CREDENTIALS");
  });

  it("rate-limits repeated attempts against one email", async () => {
    const h = createHarness();
    for (let i = 0; i < 10; i++) await loginWithPassword(h.deps, { email: "a@shop.com", password: "x" }, `10.0.0.${i}`).catch(() => null);
    expect(await code(loginWithPassword(h.deps, { email: "a@shop.com", password: "x" }, "10.0.1.1"))).toBe("RATE_LIMITED");
  });
});

describe("forgot / reset password", () => {
  it("answers neutrally and sends nothing for unknown emails", async () => {
    const h = createHarness();
    await expect(requestPasswordReset(h.deps, "ghost@shop.com", IP)).resolves.toBeUndefined();
    expect(h.email.sent).toHaveLength(0);
    expect(h.store.resets).toHaveLength(0);
  });

  it("emails a fragment link built from the trusted APP_URL and stores only a hash", async () => {
    const h = createHarness();
    h.store.seedUser({ email: "a@shop.com", passwordHash: "hashed:old" });
    await requestPasswordReset(h.deps, "A@Shop.com", IP);
    const mail = h.email.last();
    expect(mail.subject).toBe("Reset your CabinetFlow password");
    expect(mail.text).toContain("https://app.cabinetflow.test/reset-password#token=");
    const token = resetTokenFrom(mail.text);
    expect(Buffer.from(token, "base64url").length).toBe(32); // 256 bits
    expect(JSON.stringify(h.store.resets)).not.toContain(token);
    expect(h.store.resets[0]!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    // Security email logged without content.
    expect(h.store.jobs[0]).toMatchObject({ category: "security", template: "password_reset", status: "SENT" });
  });

  it("resets the password once, revokes sessions, verifies the mailbox and confirms by email", async () => {
    const h = createHarness();
    const user = h.store.seedUser({ email: "a@shop.com", passwordHash: "hashed:old" });
    const session = await loginWithPassword(h.deps, { email: "a@shop.com", password: "old" }, IP);
    await requestPasswordReset(h.deps, "a@shop.com", IP);
    const token = resetTokenFrom(h.email.last().text);

    await resetPassword(h.deps, { token, password: "brand-new-pass" }, IP);
    const after = h.store.users[0]!;
    expect(after.passwordHash).toBe("hashed:brand-new-pass");
    expect(after.sessionVersion).toBe(1);
    expect(after.refreshToken).toBeNull();
    expect(after.emailVerifiedAt).not.toBeNull(); // the link proved ownership
    expect(h.email.last().subject).toBe("Your CabinetFlow password was changed");

    // Old refresh token: refused. Old access token: refused by the session check.
    expect(await code(refreshSession(h.deps, session.refreshToken))).toBe("TOKEN_INVALID");
    expect(await code(requireActiveSession(h.deps, authedRequest(user.id, 0)))).toBe("SESSION_REVOKED");
    await expect(requireActiveSession(h.deps, authedRequest(user.id, 1))).resolves.toMatchObject({ id: user.id });

    // Reuse fails; new password works; old one doesn't.
    expect(await code(resetPassword(h.deps, { token, password: "another-pass" }, IP))).toBe("RESET_TOKEN_INVALID");
    await expect(loginWithPassword(h.deps, { email: "a@shop.com", password: "brand-new-pass" }, IP)).resolves.toBeTruthy();
    expect(await code(loginWithPassword(h.deps, { email: "a@shop.com", password: "old" }, IP))).toBe("INVALID_CREDENTIALS");
  });

  it("refuses refresh tokens minted before a reset even if one was re-stored", async () => {
    const h = createHarness();
    const user = h.store.seedUser({ email: "b@shop.com", passwordHash: "hashed:old" });
    const session = await loginWithPassword(h.deps, { email: "b@shop.com", password: "old" }, IP);
    h.store.users[0]!.sessionVersion = 1; // a reset happened
    h.store.users[0]!.refreshToken = await hashToken(session.refreshToken);
    expect(await code(refreshSession(h.deps, session.refreshToken))).toBe("SESSION_REVOKED");
    void user;
  });

  it("rejects expired tokens and tokens superseded by a newer request", async () => {
    const h = createHarness();
    h.store.seedUser({ email: "a@shop.com", passwordHash: "hashed:old" });
    await requestPasswordReset(h.deps, "a@shop.com", IP);
    const first = resetTokenFrom(h.email.last().text);
    await requestPasswordReset(h.deps, "a@shop.com", IP);
    const second = resetTokenFrom(h.email.last().text);
    expect(await code(resetPassword(h.deps, { token: first, password: "newpass12" }, IP))).toBe("RESET_TOKEN_INVALID");

    h.clock.advance(31 * MIN);
    expect(await code(resetPassword(h.deps, { token: second, password: "newpass12" }, IP))).toBe("RESET_TOKEN_INVALID");
    expect(h.store.users[0]!.passwordHash).toBe("hashed:old");
  });

  it("gives Google-only accounts sign-in guidance (opt-in set-password link) via email only", async () => {
    const h = createHarness();
    h.store.seedUser({ email: "g@gmail.com", passwordHash: null, signupMethod: "google" });
    await requestPasswordReset(h.deps, "g@gmail.com", IP);
    const mail = h.email.last();
    expect(mail.subject).toBe("How to sign in to CabinetFlow");
    expect(mail.text).toContain("Continue with Google");
    // No password is added unless the user explicitly completes the link.
    expect(h.store.users[0]!.passwordHash).toBeNull();
    await resetPassword(h.deps, { token: resetTokenFrom(mail.text), password: "chosen-pass" }, IP);
    expect(h.store.users[0]!.passwordHash).toBe("hashed:chosen-pass");
  });

  it("silently stops sending after the per-email limit", async () => {
    const h = createHarness();
    h.store.seedUser({ email: "a@shop.com", passwordHash: "hashed:old" });
    for (let i = 0; i < 5; i++) await requestPasswordReset(h.deps, "a@shop.com", `10.1.0.${i}`);
    expect(h.email.sent).toHaveLength(3);
  });
});
