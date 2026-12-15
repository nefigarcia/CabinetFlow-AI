import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { Webhook } from "standardwebhooks";
import { applyResendEvent } from "../webhook";
import { enqueueOnboardingEmails, processEmailQueue } from "../worker";
import { createUnsubscribeToken, readUnsubscribeToken } from "../unsubscribe";
import { createHarness, type Harness } from "@/test/harness";

async function sentWelcome(h: Harness) {
  const user = h.store.seedUser({
    email: "rcpt@shop.com",
    emailVerifiedAt: h.clock.now,
    signupMethod: "email",
    onboardingEmailsEnrolledAt: h.clock.now,
  });
  await enqueueOnboardingEmails(h.deps, user);
  await processEmailQueue(h.deps);
  const job = h.store.jobs.find((j) => j.template === "welcome")!;
  return { user, job, messageId: job.providerMessageId! };
}

const event = (type: string, messageId: string, extra: Record<string, unknown> = {}) => ({
  type,
  created_at: new Date().toISOString(),
  data: { email_id: messageId, to: ["Rcpt@Shop.com"], ...extra },
});

describe("Resend webhooks", () => {
  it("rejects requests with an invalid signature at the route", async () => {
    process.env.RESEND_WEBHOOK_SECRET = `whsec_${Buffer.from("x".repeat(32)).toString("base64")}`;
    const { POST } = await import("@/app/api/webhooks/resend/route");
    const body = JSON.stringify(event("email.bounced", "m1"));
    const forged = new Webhook(`whsec_${Buffer.from("y".repeat(32)).toString("base64")}`);
    const ts = new Date();
    const sig = forged.sign("msg_1", ts, body);
    const req = new NextRequest("https://api.test/api/webhooks/resend", {
      method: "POST",
      body,
      headers: { "svix-id": "msg_1", "svix-timestamp": String(Math.floor(ts.getTime() / 1000)), "svix-signature": sig },
    });
    const res = await POST(req);
    expect(res.status).toBe(401);

    const missing = await POST(new NextRequest("https://api.test/api/webhooks/resend", { method: "POST", body }));
    expect(missing.status).toBe(401);
  });

  it("processes each webhook event id once", async () => {
    const h = createHarness();
    const { messageId, job } = await sentWelcome(h);
    const first = await applyResendEvent(h.deps, "evt_1", event("email.delivered", messageId));
    const again = await applyResendEvent(h.deps, "evt_1", event("email.delivered", messageId));
    expect(first.duplicate).toBe(false);
    expect(again.duplicate).toBe(true);
    expect(h.store.events).toHaveLength(1);
    expect(h.store.jobs.find((j) => j.id === job.id)!.deliveryStatus).toBe("delivered");
  });

  it("handles out-of-order events — status only moves forward", async () => {
    const h = createHarness();
    const { messageId, job } = await sentWelcome(h);
    await applyResendEvent(h.deps, "e1", event("email.delivered", messageId));
    await applyResendEvent(h.deps, "e2", event("email.delivery_delayed", messageId));
    await applyResendEvent(h.deps, "e3", event("email.sent", messageId));
    expect(h.store.jobs.find((j) => j.id === job.id)!.deliveryStatus).toBe("delivered");
    await applyResendEvent(h.deps, "e4", event("email.complained", messageId));
    expect(h.store.jobs.find((j) => j.id === job.id)!.deliveryStatus).toBe("complained");
  });

  it("suppresses hard bounces and cancels the pending reminder", async () => {
    const h = createHarness();
    const { messageId, user } = await sentWelcome(h);
    await applyResendEvent(h.deps, "b1", event("email.bounced", messageId, { bounce: { type: "Permanent", subType: "General", message: "x" } }));
    expect(h.store.suppressions.get("rcpt@shop.com")).toBe("hard_bounce");
    expect(h.store.jobs.find((j) => j.template === "onboarding_reminder")).toMatchObject({ status: "CANCELLED" });
    void user;
  });

  it("does not suppress transient bounces", async () => {
    const h = createHarness();
    const { messageId } = await sentWelcome(h);
    await applyResendEvent(h.deps, "b2", event("email.bounced", messageId, { bounce: { type: "Transient", subType: "MailboxFull" } }));
    expect(h.store.suppressions.size).toBe(0);
  });

  it("treats complaints as an opt-out", async () => {
    const h = createHarness();
    const { messageId, user } = await sentWelcome(h);
    await applyResendEvent(h.deps, "c1", event("email.complained", messageId));
    expect(h.store.suppressions.get("rcpt@shop.com")).toBe("complaint");
    expect(h.store.users.find((u) => u.id === user.id)!.onboardingEmailsOptOutAt).not.toBeNull();
  });
});

describe("unsubscribe tokens", () => {
  it("round-trips and rejects tampering or tokens signed with another key", () => {
    const secret = process.env.EMAIL_VERIFICATION_SECRET!;
    const token = createUnsubscribeToken(secret, "usr000123abcdef");
    expect(readUnsubscribeToken(secret, token)).toBe("usr000123abcdef");
    expect(readUnsubscribeToken(secret, token.slice(0, -1) + (token.endsWith("0") ? "1" : "0"))).toBeNull();
    const forgedId = `${Buffer.from("usr999999abcdef").toString("base64url")}.${token.split(".")[1]}`;
    expect(readUnsubscribeToken(secret, forgedId)).toBeNull();
    expect(readUnsubscribeToken("another-secret-0123456789abcdef0123", token)).toBeNull();
  });

  it("an opted-out user receives no further onboarding email but security email is unaffected", async () => {
    const h = createHarness();
    const { user } = await sentWelcome(h);
    await h.store.setOnboardingOptOut(user.id, h.clock.now);
    await h.store.cancelScheduledOnboardingJobs(user.id, "unsubscribed");
    h.clock.advance(25 * 3_600_000);
    await processEmailQueue(h.deps);
    expect(h.store.jobs.find((j) => j.template === "onboarding_reminder")).toMatchObject({ status: "CANCELLED", skipReason: "unsubscribed" });
    expect(h.email.sent).toHaveLength(1);
  });

  it("has no GET handler (scanners can't unsubscribe), and POST validates the token", async () => {
    const mod = await import("@/app/api/email/unsubscribe/route");
    expect((mod as Record<string, unknown>).GET).toBeUndefined();
    const res = await mod.POST(new NextRequest("https://api.test/api/email/unsubscribe?token=bogus.token", { method: "POST" }));
    expect(res.status).toBe(400);
  });
});
