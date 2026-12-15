import { describe, expect, it } from "vitest";
import {
  computeRetentionMetrics,
  decideOnboardingReminder,
  deliveryStatusFromEventType,
  isGoogleAuthoritativeEmail,
  isPermanentBounce,
  isSubjectSafeProjectName,
  maskEmail,
  nextDeliveryStatus,
  normalizeEmail,
  onboardingEmailBlockReason,
  registerRequestSchema,
  resetPasswordRequestSchema,
  safeReturnTo,
  verificationCodeSchema,
  type RetentionCohortRow,
} from "..";
import { deriveOnboardingStatus } from "../../onboarding";

describe("email helpers", () => {
  it("normalizes by trim + lowercase only (dots and +tags preserved)", () => {
    expect(normalizeEmail("  Jane.Doe+Shop@Example.COM ")).toBe("jane.doe+shop@example.com");
    expect(normalizeEmail("j.a.n.e@gmail.com")).not.toBe(normalizeEmail("jane@gmail.com"));
  });

  it("masks addresses for display", () => {
    expect(maskEmail("jane@example.com")).toBe("ja•••@example.com");
    expect(maskEmail("j@example.com")).toBe("j•••@example.com");
  });

  it("knows when Google is authoritative for a mailbox", () => {
    expect(isGoogleAuthoritativeEmail("a@gmail.com")).toBe(true);
    expect(isGoogleAuthoritativeEmail("a@googlemail.com")).toBe(true);
    expect(isGoogleAuthoritativeEmail("a@acme.com", "acme.com")).toBe(true);
    expect(isGoogleAuthoritativeEmail("a@acme.com", "other.com")).toBe(false);
    expect(isGoogleAuthoritativeEmail("a@yahoo.com")).toBe(false);
  });
});

describe("schemas", () => {
  it("validates registration with the existing rules", () => {
    const ok = registerRequestSchema.safeParse({ email: "a@b.co", password: "12345678", firstName: "A", lastName: "B", orgName: "Shop" });
    expect(ok.success).toBe(true);
    expect(registerRequestSchema.safeParse({ email: "a@b.co", password: "short", firstName: "A", lastName: "B", orgName: "Shop" }).success).toBe(false);
  });

  it("requires a matching confirmation on reset", () => {
    const token = "t".repeat(43);
    expect(resetPasswordRequestSchema.safeParse({ token, password: "abcdefgh", confirmPassword: "abcdefgh" }).success).toBe(true);
    expect(resetPasswordRequestSchema.safeParse({ token, password: "abcdefgh", confirmPassword: "abcdefgX" }).success).toBe(false);
  });

  it("accepts only 6-digit codes", () => {
    expect(verificationCodeSchema.safeParse("012345").success).toBe(true);
    expect(verificationCodeSchema.safeParse("12345").success).toBe(false);
    expect(verificationCodeSchema.safeParse("12a456").success).toBe(false);
  });
});

describe("safeReturnTo (open-redirect guard)", () => {
  it("allows internal paths", () => {
    expect(safeReturnTo("/projects/abc/editor?onboarding=1")).toBe("/projects/abc/editor?onboarding=1");
    expect(safeReturnTo("/onboarding")).toBe("/onboarding");
  });

  it("rejects external, protocol-relative and scheme URLs", () => {
    for (const bad of [
      "https://evil.com",
      "//evil.com",
      "/\\evil.com",
      "\\\\evil.com",
      "javascript:alert(1)",
      "/javascript:alert(1)",
      "evil.com/path",
      " /\t/evil.com",
      null,
      undefined,
      "",
    ]) {
      expect(safeReturnTo(bad as string)).toBe("/dashboard");
    }
  });

  it("never returns to auth pages (no loops)", () => {
    expect(safeReturnTo("/login?returnTo=/x")).toBe("/dashboard");
    expect(safeReturnTo("/reset-password")).toBe("/dashboard");
  });
});

const status = (counts: { projects: number; cabinets: number }, firstProject: { id: string; name: string } | null) =>
  deriveOnboardingStatus({
    counts: { clients: counts.projects, projects: counts.projects, rooms: counts.projects, cabinets: counts.cabinets },
    firstProject,
    firstRoomId: null,
  });

describe("onboarding reminder decision", () => {
  it("case A: no project → generic reminder", () => {
    expect(decideOnboardingReminder(status({ projects: 0, cabinets: 0 }, null), null)).toEqual({ action: "send", variant: "no_project" });
  });

  it("case B: project without cabinet → personalized", () => {
    const d = decideOnboardingReminder(status({ projects: 1, cabinets: 0 }, { id: "p1", name: "Kitchen" }), {
      id: "p1",
      name: "Kitchen",
      clientName: "Johnson",
    });
    expect(d).toMatchObject({ action: "send", variant: "project", projectId: "p1", nameSafeForSubject: true });
  });

  it("case B with an inaccessible project falls back to case A", () => {
    expect(decideOnboardingReminder(status({ projects: 1, cabinets: 0 }, { id: "p1", name: "K" }), null)).toEqual({ action: "send", variant: "no_project" });
  });

  it("case C: activated → skip", () => {
    expect(decideOnboardingReminder(status({ projects: 1, cabinets: 2 }, { id: "p1", name: "K" }), null)).toEqual({ action: "skip", reason: "activated" });
  });

  it("case D: eligibility blocks", () => {
    const base = { enabled: true, userExists: true, emailVerified: true, optedOut: false, suppressed: false };
    expect(onboardingEmailBlockReason(base)).toBeNull();
    expect(onboardingEmailBlockReason({ ...base, optedOut: true })).toBe("unsubscribed");
    expect(onboardingEmailBlockReason({ ...base, suppressed: true })).toBe("suppressed");
    expect(onboardingEmailBlockReason({ ...base, userExists: false })).toBe("user_missing");
    expect(onboardingEmailBlockReason({ ...base, emailVerified: false })).toBe("unverified");
    expect(onboardingEmailBlockReason({ ...base, enabled: false })).toBe("disabled");
  });

  it("keeps client details out of subject lines", () => {
    expect(isSubjectSafeProjectName("Kitchen Remodel", "Johnson Residence")).toBe(true);
    expect(isSubjectSafeProjectName("Johnson Kitchen", "Mary Johnson")).toBe(false);
    expect(isSubjectSafeProjectName("12 Elm St 55501", null)).toBe(false);
    expect(isSubjectSafeProjectName("call 555-123-4567", null)).toBe(false);
    expect(isSubjectSafeProjectName("x".repeat(41), null)).toBe(false);
    expect(isSubjectSafeProjectName("a@b.com kitchen", null)).toBe(false);
  });
});

describe("delivery status ordering", () => {
  it("only moves forward", () => {
    expect(nextDeliveryStatus(null, "sent")).toBe("sent");
    expect(nextDeliveryStatus("delivered", "delivery_delayed")).toBeNull();
    expect(nextDeliveryStatus("delivered", "sent")).toBeNull();
    expect(nextDeliveryStatus("delivered", "bounced")).toBe("bounced");
    expect(nextDeliveryStatus("bounced", "delivered")).toBeNull();
    expect(nextDeliveryStatus("delivered", "complained")).toBe("complained");
    expect(deliveryStatusFromEventType("email.delivery_delayed")).toBe("delivery_delayed");
    expect(deliveryStatusFromEventType("contact.created")).toBeNull();
  });

  it("classifies bounces conservatively", () => {
    expect(isPermanentBounce({ type: "Permanent", subType: "General" })).toBe(true);
    expect(isPermanentBounce({ type: "Transient", subType: "MailboxFull" })).toBe(false);
    expect(isPermanentBounce(undefined)).toBe(true);
  });
});

describe("retention metrics", () => {
  const now = new Date("2026-12-20T12:00:00Z");
  const row = (registered: string, activeDays: string[], extra: Partial<RetentionCohortRow> = {}): RetentionCohortRow => ({
    registeredAt: new Date(registered),
    signupMethod: "email",
    activeDays,
    firstProjectAt: null,
    activatedAt: null,
    reminderSentAt: null,
    ...extra,
  });

  it("excludes users whose observation window hasn't closed from the denominator", () => {
    const m = computeRetentionMetrics(
      [
        row("2026-12-20T08:00:00Z", ["2026-12-20"]), // registered today — not eligible for either
        row("2026-12-19T08:00:00Z", ["2026-12-20"]), // day +1 not over yet
        row("2026-12-18T23:00:00Z", ["2026-12-19"]), // eligible, returned day 1
        row("2026-12-01T10:00:00Z", ["2026-12-02", "2026-12-09"]), // eligible both, returned both
        row("2026-12-05T10:00:00Z", []), // eligible both, returned neither
      ],
      now,
    );
    expect(m.cohortSize).toBe(5);
    expect(m.day1Return).toEqual({ numerator: 2, denominator: 3, rate: 2 / 3 });
    expect(m.week1Return).toEqual({ numerator: 1, denominator: 2, rate: 0.5 });
  });

  it("counts activations after a reminder without claiming causation", () => {
    const m = computeRetentionMetrics(
      [
        row("2026-12-01T10:00:00Z", [], { reminderSentAt: new Date("2026-12-02T10:00:00Z"), activatedAt: new Date("2026-12-03T10:00:00Z") }),
        row("2026-12-01T10:00:00Z", [], { reminderSentAt: null, activatedAt: new Date("2026-12-01T11:00:00Z") }),
        row("2026-12-01T10:00:00Z", [], { reminderSentAt: new Date("2026-12-02T10:00:00Z") }),
        row("2026-12-01T10:00:00Z", [], { signupMethod: "google", firstProjectAt: new Date() }),
      ],
      now,
    );
    expect(m.remindersSent).toBe(2);
    expect(m.activatedAfterReminder).toBe(1);
    expect(m.activation).toEqual({ numerator: 2, denominator: 4, rate: 0.5 });
    expect(m.bySignupMethod).toEqual({ email: 3, google: 1, legacyOrUnknown: 0 });
    expect(m.firstProjects).toBe(1);
  });

  it("reports null rates for empty denominators", () => {
    expect(computeRetentionMetrics([], now).day1Return.rate).toBeNull();
  });
});
