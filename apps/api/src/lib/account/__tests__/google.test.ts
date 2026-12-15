import { describe, expect, it } from "vitest";
import { completeGoogleRegistration, linkGoogleToUser, startGoogleSignIn } from "../google";
import { issueGoogleNonce } from "../google-verifier";
import { AccountError } from "../errors";
import { createHarness, type Harness } from "@/test/harness";

const IP = "203.0.113.20";

/** A Google credential the fake verifier accepts, bound to a fresh nonce. */
function credential(h: Harness, claims: Record<string, unknown>) {
  const { nonce, nonceToken } = issueGoogleNonce(h.deps.secret, h.clock.now);
  const token = `idtoken-${Math.random()}`;
  h.google.tokens.set(token, { nonce, ...claims });
  return { credential: token, nonceToken };
}

async function code(p: Promise<unknown>) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(AccountError);
  return (err as AccountError).code;
}

describe("Google sign-up / sign-in", () => {
  it("new Gmail user → profile step (no code) → org + owner with identity, no password", async () => {
    const h = createHarness();
    const start = await startGoogleSignIn(h.deps, credential(h, { sub: "g-1", email: "New.User@gmail.com", givenName: "Nia", familyName: "Ng" }), IP);
    expect(start.status).toBe("needs_profile");
    if (start.status !== "needs_profile") return;
    expect(start.requiresEmailCode).toBe(false);
    expect(start.firstName).toBe("Nia");
    expect(h.store.users).toHaveLength(0);

    const done = await completeGoogleRegistration(
      h.deps,
      { registrationToken: start.registrationToken, firstName: "Nia", lastName: "Ng", orgName: "Ng Woodworks" },
      IP,
    );
    expect(done.isNewAccount).toBe(true);
    expect(done.org.name).toBe("Ng Woodworks");
    const user = h.store.users[0]!;
    expect(user.email).toBe("new.user@gmail.com");
    expect(user.passwordHash).toBeNull();
    expect(user.signupMethod).toBe("google");
    expect(user.emailVerifiedAt).not.toBeNull();
    expect(h.store.identities).toEqual([expect.objectContaining({ providerAccountId: "g-1", userId: user.id })]);
    expect(h.store.jobs.find((j) => j.template === "welcome")?.status).toBe("SENT");

    // Completion is exactly-once.
    expect(
      await code(completeGoogleRegistration(h.deps, { registrationToken: start.registrationToken, firstName: "N", lastName: "N", orgName: "Dup Org" }, IP)),
    ).toBe("REGISTRATION_COMPLETED");
    expect(h.store.users).toHaveLength(1);
  });

  it("returning user signs in with the existing org and role — no new account", async () => {
    const h = createHarness();
    const existing = h.store.seedUser({ email: "r@gmail.com", role: "designer", emailVerifiedAt: new Date() });
    h.store.identities.push({ userId: existing.id, provider: "google", providerAccountId: "g-r", email: "r@gmail.com", lastUsedAt: null });
    const res = await startGoogleSignIn(h.deps, credential(h, { sub: "g-r", email: "r@gmail.com" }), IP);
    expect(res.status).toBe("signed_in");
    if (res.status !== "signed_in") return;
    expect(res.isNewAccount).toBe(false);
    expect(res.user.id).toBe(existing.id);
    expect(res.user.role).toBe("designer");
    expect(res.org.id).toBe(existing.orgId);
    expect(h.store.users).toHaveLength(1);
  });

  it("rejects invalid tokens, nonce mismatches and replays", async () => {
    const h = createHarness();
    const { nonceToken } = issueGoogleNonce(h.deps.secret, h.clock.now);
    expect(await code(startGoogleSignIn(h.deps, { credential: "forged-token-xxxxxxxxxxxx", nonceToken }, IP))).toBe("GOOGLE_TOKEN_INVALID");

    const wrongNonce = credential(h, { sub: "g-x" });
    h.google.tokens.set(wrongNonce.credential, { ...h.google.tokens.get(wrongNonce.credential), nonce: "other" });
    expect(await code(startGoogleSignIn(h.deps, wrongNonce, IP))).toBe("GOOGLE_TOKEN_INVALID");

    const ok = credential(h, { sub: "g-y", email: "y@gmail.com" });
    await startGoogleSignIn(h.deps, ok, IP);
    expect(await code(startGoogleSignIn(h.deps, ok, IP))).toBe("GOOGLE_TOKEN_INVALID"); // replay

    const tampered = credential(h, { sub: "g-z" });
    expect(await code(startGoogleSignIn(h.deps, { ...tampered, nonceToken: tampered.nonceToken.replace(/.$/, "0") }, IP))).toBe("GOOGLE_TOKEN_INVALID");

    h.clock.advance(11 * 60_000);
    const late = credential(h, { sub: "g-late" });
    h.clock.advance(11 * 60_000);
    expect(await code(startGoogleSignIn(h.deps, late, IP))).toBe("GOOGLE_TOKEN_INVALID"); // expired nonce
  });

  it("rejects Google accounts whose email isn't verified", async () => {
    const h = createHarness();
    expect(await code(startGoogleSignIn(h.deps, credential(h, { sub: "g-u", emailVerified: false }), IP))).toBe("GOOGLE_EMAIL_UNVERIFIED");
  });

  it("never links automatically to an existing email/password account", async () => {
    const h = createHarness();
    h.store.seedUser({ email: "owner@gmail.com", passwordHash: "hashed:pw" });
    const res = await startGoogleSignIn(h.deps, credential(h, { sub: "g-attacker", email: "owner@gmail.com" }), IP);
    expect(res).toEqual({ status: "link_required", emailMasked: "ow•••@gmail.com" });
    expect(h.store.identities).toHaveLength(0);
    expect(h.store.pending).toHaveLength(0);
    expect(h.store.users).toHaveLength(1);
  });

  it("requires a mailbox code when Google isn't authoritative for the domain", async () => {
    const h = createHarness();
    const start = await startGoogleSignIn(h.deps, credential(h, { sub: "g-yahoo", email: "pat@yahoo.com" }), IP);
    if (start.status !== "needs_profile") throw new Error("expected needs_profile");
    expect(start.requiresEmailCode).toBe(true);
    const mailed = h.email.codeFromLast();
    const base = { registrationToken: start.registrationToken, firstName: "Pat", lastName: "Y", orgName: "Pat Shop" };
    expect(await code(completeGoogleRegistration(h.deps, base, IP))).toBe("CODE_REQUIRED");
    const wrong = mailed === "000000" ? "111111" : "000000";
    expect(await code(completeGoogleRegistration(h.deps, { ...base, code: wrong }, IP))).toBe("INVALID_CODE");
    const done = await completeGoogleRegistration(h.deps, { ...base, code: mailed }, IP);
    expect(done.isNewAccount).toBe(true);
  });

  it("treats a matching Workspace hosted domain as authoritative", async () => {
    const h = createHarness();
    const start = await startGoogleSignIn(h.deps, credential(h, { sub: "g-ws", email: "lee@acme-cabinets.com", hostedDomain: "acme-cabinets.com" }), IP);
    expect(start.status === "needs_profile" && start.requiresEmailCode).toBe(false);
  });

  it("links Google to the signed-in user; refuses an identity owned by someone else", async () => {
    const h = createHarness();
    const a = h.store.seedUser({ email: "a@shop.com", passwordHash: "hashed:pw" });
    const b = h.store.seedUser({ email: "b@shop.com", passwordHash: "hashed:pw" });
    await expect(linkGoogleToUser(h.deps, a.id, credential(h, { sub: "g-shared", email: "a@gmail.com" }))).resolves.toEqual({ linked: true });
    expect(await code(linkGoogleToUser(h.deps, b.id, credential(h, { sub: "g-shared", email: "a@gmail.com" })))).toBe("GOOGLE_ALREADY_LINKED");
    expect(h.store.identities).toHaveLength(1);

    // After linking, Google sign-in lands in A's existing org.
    const res = await startGoogleSignIn(h.deps, credential(h, { sub: "g-shared", email: "a@gmail.com" }), IP);
    expect(res.status === "signed_in" && res.user.id).toBe(a.id);
  });

  it("does not create a second account when the same Google identity completes twice concurrently", async () => {
    const h = createHarness();
    const s1 = await startGoogleSignIn(h.deps, credential(h, { sub: "g-race", email: "race@gmail.com" }), IP);
    const s2 = await startGoogleSignIn(h.deps, credential(h, { sub: "g-race", email: "race@gmail.com" }), IP);
    if (s1.status !== "needs_profile" || s2.status !== "needs_profile") throw new Error("expected needs_profile");
    const body = { firstName: "R", lastName: "R", orgName: "Race Shop" };
    const results = await Promise.allSettled([
      completeGoogleRegistration(h.deps, { ...body, registrationToken: s1.registrationToken }, IP),
      completeGoogleRegistration(h.deps, { ...body, registrationToken: s2.registrationToken }, IP),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(h.store.users).toHaveLength(1);
  });
});
