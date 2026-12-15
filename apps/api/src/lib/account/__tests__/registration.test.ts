import { describe, expect, it } from "vitest";
import { verifyAccessToken } from "@/lib/auth";
import { resendRegistrationCode, startEmailRegistration, verifyEmailRegistration } from "../registration";
import { AccountError } from "../errors";
import { createHarness, MIN } from "@/test/harness";

const IP = "203.0.113.7";
const input = {
  email: "  Jane.Doe+shop@Example.COM ",
  password: "correct horse",
  firstName: "Jane",
  lastName: "Doe",
  orgName: "Doe Cabinetry",
};

async function rejects(p: Promise<unknown>, code: string) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(AccountError);
  expect((err as AccountError).code).toBe(code);
  return err as AccountError;
}

describe("verified email registration", () => {
  it("creates nothing and issues no tokens until the code is verified", async () => {
    const h = createHarness();
    const res = await startEmailRegistration(h.deps, input, IP);

    expect(res.emailMasked).toBe("ja•••@example.com");
    expect(res).not.toHaveProperty("accessToken");
    expect(JSON.stringify(res)).not.toContain("jane.doe"); // raw address never echoed
    expect(h.store.users).toHaveLength(0);
    expect(h.store.pending).toHaveLength(1);
    // Normalized: trimmed + lowercased, dots and +tag preserved.
    expect(h.store.pending[0]!.email).toBe("jane.doe+shop@example.com");
    expect(h.store.pending[0]!.passwordHash).toBe("hashed:correct horse");
    expect(h.email.sent).toHaveLength(1);
    expect(h.email.last().subject).toBe("Your CabinetFlow verification code");
  });

  it("stores only a keyed hash of the code, never the code", async () => {
    const h = createHarness();
    await startEmailRegistration(h.deps, input, IP);
    const code = h.email.codeFromLast();
    const dump = JSON.stringify({ c: h.store.challenges, p: h.store.pending, j: h.store.jobs });
    expect(dump).not.toContain(code);
    expect(h.store.challenges[0]!.codeHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("verifies, creates org + verified owner exactly once, signs in and enqueues onboarding email", async () => {
    const h = createHarness();
    const started = await startEmailRegistration(h.deps, input, IP);
    const code = h.email.codeFromLast();

    const res = await verifyEmailRegistration(h.deps, { registrationToken: started.registrationToken, code }, IP);

    expect(res.isNewAccount).toBe(true);
    expect(res.user.role).toBe("owner");
    expect(res.user.emailVerified).toBe(true);
    expect(res.org.name).toBe("Doe Cabinetry");
    const payload = await verifyAccessToken(res.accessToken);
    expect(payload.userId).toBe(res.user.id);
    expect(payload.sv).toBe(0);

    expect(h.store.users).toHaveLength(1);
    const user = h.store.users[0]!;
    expect(user.emailVerifiedAt).toEqual(h.clock.now);
    expect(user.signupMethod).toBe("email");
    expect(user.onboardingEmailsEnrolledAt).not.toBeNull();
    expect(user.refreshToken).not.toBeNull();

    // Welcome sent inline + reminder scheduled 24h out.
    const welcome = h.store.jobs.find((j) => j.template === "welcome")!;
    const reminder = h.store.jobs.find((j) => j.template === "onboarding_reminder")!;
    expect(welcome.status).toBe("SENT");
    expect(h.email.last().subject).toBe("Your CabinetFlow workspace is ready");
    expect(reminder.status).toBe("SCHEDULED");
    expect(reminder.scheduledAt.getTime() - h.clock.now.getTime()).toBe(24 * 60 * MIN);

    expect(h.store.productEvents.map((e) => e.type)).toEqual(
      expect.arrayContaining(["registration_completed", "email_verified"]),
    );
  });

  it("rejects an invalid code and reports remaining attempts", async () => {
    const h = createHarness();
    const started = await startEmailRegistration(h.deps, input, IP);
    const code = h.email.codeFromLast();
    const wrong = code === "000000" ? "111111" : "000000";
    const err = await rejects(verifyEmailRegistration(h.deps, { registrationToken: started.registrationToken, code: wrong }, IP), "INVALID_CODE");
    expect(err.extra.attemptsRemaining).toBe(4);
    expect(h.store.users).toHaveLength(0);
  });

  it("rejects an expired code (10 minutes)", async () => {
    const h = createHarness();
    const started = await startEmailRegistration(h.deps, input, IP);
    const code = h.email.codeFromLast();
    h.clock.advance(10 * MIN + 1000);
    await rejects(verifyEmailRegistration(h.deps, { registrationToken: started.registrationToken, code }, IP), "CODE_EXPIRED");
    expect(h.store.users).toHaveLength(0);
  });

  it("locks the challenge after five attempts — even the right code then fails", async () => {
    const h = createHarness();
    const started = await startEmailRegistration(h.deps, input, IP);
    const code = h.email.codeFromLast();
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 4; i++) {
      await rejects(verifyEmailRegistration(h.deps, { registrationToken: started.registrationToken, code: wrong }, IP), "INVALID_CODE");
    }
    await rejects(verifyEmailRegistration(h.deps, { registrationToken: started.registrationToken, code: wrong }, IP), "TOO_MANY_ATTEMPTS");
    await rejects(verifyEmailRegistration(h.deps, { registrationToken: started.registrationToken, code }, IP), "TOO_MANY_ATTEMPTS");
    expect(h.store.users).toHaveLength(0);
  });

  it("enforces the 60s resend cooldown; a new code invalidates the old one", async () => {
    const h = createHarness();
    const started = await startEmailRegistration(h.deps, input, IP);
    const first = h.email.codeFromLast();

    await rejects(resendRegistrationCode(h.deps, started.registrationToken, IP), "RESEND_COOLDOWN");
    h.clock.advance(61_000);
    await resendRegistrationCode(h.deps, started.registrationToken, IP);
    const second = h.email.codeFromLast();
    expect(h.email.sent).toHaveLength(2);

    if (first !== second) {
      await rejects(verifyEmailRegistration(h.deps, { registrationToken: started.registrationToken, code: first }, IP), "INVALID_CODE");
    }
    const res = await verifyEmailRegistration(h.deps, { registrationToken: started.registrationToken, code: second }, IP);
    expect(res.isNewAccount).toBe(true);
  });

  it("caps codes per registration per hour", async () => {
    const h = createHarness();
    const started = await startEmailRegistration(h.deps, input, IP);
    for (let i = 0; i < 4; i++) {
      h.clock.advance(61_000);
      await resendRegistrationCode(h.deps, started.registrationToken, `198.51.100.${i}`);
    }
    h.clock.advance(61_000);
    await rejects(resendRegistrationCode(h.deps, started.registrationToken, IP), "RATE_LIMITED");
  });

  it("consumes a code exactly once under concurrent verification", async () => {
    const h = createHarness();
    const started = await startEmailRegistration(h.deps, input, IP);
    const code = h.email.codeFromLast();
    const results = await Promise.allSettled([
      verifyEmailRegistration(h.deps, { registrationToken: started.registrationToken, code }, IP),
      verifyEmailRegistration(h.deps, { registrationToken: started.registrationToken, code }, IP),
      verifyEmailRegistration(h.deps, { registrationToken: started.registrationToken, code }, IP),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    expect(ok).toHaveLength(1);
    for (const r of results.filter((x) => x.status === "rejected")) {
      expect(["CODE_ALREADY_USED", "REGISTRATION_COMPLETED"]).toContain(((r as PromiseRejectedResult).reason as AccountError).code);
    }
    expect(h.store.users).toHaveLength(1);
    expect(h.store.jobs.filter((j) => j.template === "welcome")).toHaveLength(1);
  });

  it("cannot be replayed after success", async () => {
    const h = createHarness();
    const started = await startEmailRegistration(h.deps, input, IP);
    const code = h.email.codeFromLast();
    await verifyEmailRegistration(h.deps, { registrationToken: started.registrationToken, code }, IP);
    await rejects(verifyEmailRegistration(h.deps, { registrationToken: started.registrationToken, code }, IP), "REGISTRATION_COMPLETED");
  });

  it("does not reveal existing accounts: same response, notice email instead of a code", async () => {
    const h = createHarness();
    h.store.seedUser({ email: "jane.doe+shop@example.com", passwordHash: "hashed:old" });
    const res = await startEmailRegistration(h.deps, input, IP);
    expect(Object.keys(res).sort()).toEqual(["codeExpiresAt", "emailMasked", "registrationToken", "resendAvailableAt"]);
    expect(h.email.last().subject).toBe("You already have a CabinetFlow account");
    expect(h.email.last().text).not.toMatch(/\b\d{3} \d{3}\b/);
    // Guessing can't create a duplicate either.
    for (const code of ["000000", "123456"]) {
      await verifyEmailRegistration(h.deps, { registrationToken: res.registrationToken, code }, IP).catch(() => null);
    }
    expect(h.store.users).toHaveLength(1);
  });

  it("returns ACCOUNT_EXISTS if the email became registered meanwhile (no duplicate account)", async () => {
    const h = createHarness();
    const started = await startEmailRegistration(h.deps, input, IP);
    const code = h.email.codeFromLast();
    h.store.seedUser({ email: "jane.doe+shop@example.com" });
    await rejects(verifyEmailRegistration(h.deps, { registrationToken: started.registrationToken, code }, IP), "ACCOUNT_EXISTS");
    expect(h.store.users).toHaveLength(1);
  });

  it("rate-limits registrations per email", async () => {
    const h = createHarness();
    for (let i = 0; i < 5; i++) await startEmailRegistration(h.deps, input, `192.0.2.${i}`);
    await rejects(startEmailRegistration(h.deps, input, "192.0.2.99"), "RATE_LIMITED");
  });

  it("still registers when the email provider is down for the welcome email", async () => {
    const h = createHarness();
    const started = await startEmailRegistration(h.deps, input, IP);
    const code = h.email.codeFromLast();
    h.email.failNext(true);
    const res = await verifyEmailRegistration(h.deps, { registrationToken: started.registrationToken, code }, IP);
    expect(res.isNewAccount).toBe(true);
    const welcome = h.store.jobs.find((j) => j.template === "welcome")!;
    expect(welcome.status).toBe("SCHEDULED"); // the cron worker will retry
    expect(welcome.attempts).toBe(1);
  });

  it("does not enroll anyone when onboarding emails are disabled", async () => {
    const h = createHarness({ onboardingEmails: false });
    const started = await startEmailRegistration(h.deps, input, IP);
    await verifyEmailRegistration(h.deps, { registrationToken: started.registrationToken, code: h.email.codeFromLast() }, IP);
    expect(h.store.jobs.filter((j) => j.category === "onboarding")).toHaveLength(0);
  });
});
