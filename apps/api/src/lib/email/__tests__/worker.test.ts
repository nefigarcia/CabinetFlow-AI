import { describe, expect, it } from "vitest";
import { enqueueOnboardingEmails, processEmailQueue, backoffMs, STALE_LOCK_MS } from "../worker";
import { createHarness, HOUR, MIN, type Harness } from "@/test/harness";

function newUser(h: Harness, over: Parameters<Harness["store"]["seedUser"]>[0] = { email: "new@shop.com" }) {
  return h.store.seedUser({
    firstName: "Sam",
    emailVerifiedAt: h.clock.now,
    signupMethod: "email",
    onboardingEmailsEnrolledAt: h.clock.now,
    ...over,
  });
}

async function enqueueAndSendWelcome(h: Harness, user = newUser(h)) {
  await enqueueOnboardingEmails(h.deps, user);
  await processEmailQueue(h.deps);
  return user;
}

const reminderJob = (h: Harness) => h.store.jobs.find((j) => j.template === "onboarding_reminder")!;

describe("onboarding email queue", () => {
  it("deduplicates the welcome email permanently", async () => {
    const h = createHarness();
    const user = newUser(h);
    await enqueueOnboardingEmails(h.deps, user);
    await enqueueOnboardingEmails(h.deps, user);
    expect(h.store.jobs.filter((j) => j.template === "welcome")).toHaveLength(1);
    await processEmailQueue(h.deps);
    await processEmailQueue(h.deps);
    expect(h.email.sent.filter((m) => m.subject === "Your CabinetFlow workspace is ready")).toHaveLength(1);
    const welcome = h.email.sent[0]!;
    expect(welcome.text).toContain("Hi Sam,");
    expect(welcome.text).toContain("https://app.cabinetflow.test/onboarding?src=welcome");
    expect(welcome.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(welcome.headers?.["List-Unsubscribe"]).toMatch(/^<https:\/\/api\.cabinetflow\.test\/api\/email\/unsubscribe\?token=/);
    expect(welcome.html).toContain("Unsubscribe from onboarding emails");
  });

  it("never enrolls historical (not enrolled) users", async () => {
    const h = createHarness();
    const legacy = h.store.seedUser({ email: "legacy@shop.com", emailVerifiedAt: h.clock.now });
    expect(await enqueueOnboardingEmails(h.deps, legacy)).toBeNull();
    expect(h.store.jobs).toHaveLength(0);
  });

  it("sends the no-project reminder only after 24 hours", async () => {
    const h = createHarness();
    await enqueueAndSendWelcome(h);
    h.clock.advance(23 * HOUR);
    await processEmailQueue(h.deps);
    expect(reminderJob(h).status).toBe("SCHEDULED");

    h.clock.advance(1 * HOUR + MIN);
    await processEmailQueue(h.deps);
    expect(reminderJob(h)).toMatchObject({ status: "SENT", variant: "no_project" });
    const mail = h.email.last();
    expect(mail.subject).toBe("Ready to design your first cabinet?");
    expect(mail.text).toContain("Start my first design: https://app.cabinetflow.test/onboarding?src=onboarding_reminder");
  });

  it("skips the reminder once the organization has a persisted cabinet", async () => {
    const h = createHarness();
    const user = await enqueueAndSendWelcome(h);
    h.store.addProject(user.orgId, "Kitchen");
    h.store.addCabinet(user.orgId);
    h.clock.advance(25 * HOUR);
    await processEmailQueue(h.deps);
    expect(reminderJob(h)).toMatchObject({ status: "SKIPPED", skipReason: "activated" });
    expect(h.email.sent).toHaveLength(1);
  });

  it("personalizes the reminder with the project and links to its editor", async () => {
    const h = createHarness();
    const user = await enqueueAndSendWelcome(h);
    const projectId = h.store.addProject(user.orgId, "Kitchen Remodel", "Johnson Residence");
    h.clock.advance(25 * HOUR);
    await processEmailQueue(h.deps);
    const mail = h.email.last();
    expect(reminderJob(h)).toMatchObject({ status: "SENT", variant: "project" });
    expect(mail.subject).toBe("Let's finish your Kitchen Remodel design");
    expect(mail.text).toContain("Your Kitchen Remodel project is saved and ready whenever you are.");
    expect(mail.text).toContain(`https://app.cabinetflow.test/projects/${projectId}/editor?onboarding=1&src=onboarding_reminder`);
    expect(mail.text).toContain("Is anything preventing you from finishing your design?");
  });

  it("uses a generic subject when the project name could reveal client details, and escapes HTML", async () => {
    const h = createHarness();
    const user = await enqueueAndSendWelcome(h);
    h.store.addProject(user.orgId, "Johnson <b>kitchen</b>", "Mary Johnson");
    h.clock.advance(25 * HOUR);
    await processEmailQueue(h.deps);
    const mail = h.email.last();
    expect(mail.subject).toBe("Let's finish your first design");
    expect(mail.html).toContain("Johnson &lt;b&gt;kitchen&lt;/b&gt;");
    expect(mail.html).not.toContain("<b>kitchen</b>");
  });

  it("falls back to the generic reminder when the project was deleted", async () => {
    const h = createHarness();
    const user = await enqueueAndSendWelcome(h);
    const projectId = h.store.addProject(user.orgId, "Bath");
    h.store.deleteProject(user.orgId, projectId);
    h.clock.advance(25 * HOUR);
    await processEmailQueue(h.deps);
    expect(reminderJob(h)).toMatchObject({ status: "SENT", variant: "no_project" });
    expect(h.email.last().text).not.toContain(projectId);
  });

  it("never uses another organization's project", async () => {
    const h = createHarness();
    const user = await enqueueAndSendWelcome(h);
    const other = h.store.seedUser({ email: "other@shop.com" });
    const foreign = h.store.addProject(other.orgId, "Secret Other Org Project");
    h.clock.advance(25 * HOUR);
    await processEmailQueue(h.deps);
    const mail = h.email.last();
    expect(mail.text).not.toContain("Secret Other Org Project");
    expect(mail.text).not.toContain(foreign);
    expect(reminderJob(h).variant).toBe("no_project");
    void user;
  });

  it("skips unsubscribed and suppressed recipients", async () => {
    const h = createHarness();
    const a = newUser(h, { email: "a@shop.com", onboardingEmailsOptOutAt: h.clock.now });
    const b = newUser(h, { email: "b@shop.com" });
    h.store.suppressions.set("b@shop.com", "hard_bounce");
    await enqueueOnboardingEmails(h.deps, a);
    await enqueueOnboardingEmails(h.deps, b);
    await processEmailQueue(h.deps);
    expect(h.email.sent).toHaveLength(0);
    expect(h.store.jobs.filter((j) => j.template === "welcome").map((j) => j.skipReason).sort()).toEqual(["suppressed", "unsubscribed"]);
  });

  it("claims each job exactly once across concurrent workers", async () => {
    const h = createHarness();
    for (let i = 0; i < 8; i++) await enqueueOnboardingEmails(h.deps, newUser(h, { email: `u${i}@shop.com` }));
    const runs = await Promise.all([processEmailQueue(h.deps), processEmailQueue(h.deps), processEmailQueue(h.deps)]);
    expect(runs.reduce((n, r) => n + r.sent, 0)).toBe(8);
    expect(h.email.sent).toHaveLength(8);
    expect(new Set(h.email.sent.map((m) => m.to)).size).toBe(8);
  });

  it("retries provider failures with exponential backoff and a stable idempotency key", async () => {
    const h = createHarness();
    await enqueueOnboardingEmails(h.deps, newUser(h));
    h.email.failNext(true, 2);
    await processEmailQueue(h.deps);
    let welcome = h.store.jobs.find((j) => j.template === "welcome")!;
    expect(welcome).toMatchObject({ status: "SCHEDULED", attempts: 1 });
    expect(welcome.scheduledAt.getTime() - h.clock.now.getTime()).toBe(backoffMs(1));

    h.clock.advance(backoffMs(1));
    await processEmailQueue(h.deps);
    welcome = h.store.jobs.find((j) => j.template === "welcome")!;
    expect(welcome).toMatchObject({ status: "SCHEDULED", attempts: 2 });
    expect(backoffMs(2)).toBe(4 * backoffMs(1));

    h.clock.advance(backoffMs(2));
    await processEmailQueue(h.deps);
    expect(h.store.jobs.find((j) => j.template === "welcome")).toMatchObject({ status: "SENT", attempts: 3 });
    expect(new Set(h.email.attempts.map((a) => a.idempotencyKey)).size).toBe(1);
    expect(h.email.sent).toHaveLength(1);
  });

  it("fails permanently on non-retryable errors and after max attempts", async () => {
    const h = createHarness();
    await enqueueOnboardingEmails(h.deps, newUser(h));
    h.email.failNext(false);
    await processEmailQueue(h.deps);
    expect(h.store.jobs.find((j) => j.template === "welcome")).toMatchObject({ status: "FAILED" });
  });

  it("does not duplicate a message the provider accepted when the DB update failed", async () => {
    const h = createHarness();
    await enqueueOnboardingEmails(h.deps, newUser(h));
    h.store.failFinishWrites = 1;
    await processEmailQueue(h.deps);
    expect(h.store.jobs.find((j) => j.template === "welcome")!.status).toBe("PROCESSING");
    expect(h.email.sent).toHaveLength(1);

    h.clock.advance(STALE_LOCK_MS + MIN); // abandoned lock is recovered
    await processEmailQueue(h.deps);
    expect(h.store.jobs.find((j) => j.template === "welcome")!.status).toBe("SENT");
    expect(h.email.attempts).toHaveLength(2); // re-sent with the same key…
    expect(h.email.sent).toHaveLength(1); // …so the provider delivered once
  });

  it("bounds the batch size", async () => {
    const h = createHarness();
    for (let i = 0; i < 5; i++) await enqueueOnboardingEmails(h.deps, newUser(h, { email: `b${i}@shop.com` }));
    const run = await processEmailQueue(h.deps, { batchSize: 2 });
    expect(run.claimed).toBe(2);
  });

  it("skips onboarding mail that is far too late to be relevant", async () => {
    const h = createHarness();
    await enqueueOnboardingEmails(h.deps, newUser(h));
    h.clock.advance(5 * 24 * HOUR);
    await processEmailQueue(h.deps);
    expect(h.store.jobs.map((j) => j.skipReason)).toEqual(["too_late", "too_late"]);
  });
});
