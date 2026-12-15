import { computeRetentionMetrics, utcDay, type RetentionCohortRow, type RetentionMetrics } from "@woodcraft/shared";
import { prisma } from "@/lib/prisma";

// Internal retention + email report for platform admins. Read-only.
// Cohort = accounts created through VERIFIED signup (signup_method set) in
// the window — historical accounts are excluded so pre-launch users don't
// distort the denominators. See retention.ts for metric definitions.

export interface AdminRetentionReport {
  window: { from: string; to: string; days: number };
  registrations: {
    started: number;
    verified: number;
    pendingVerification: number;
    google: number;
    emailPassword: number;
  };
  emails: {
    welcomeSent: number;
    remindersSent: number;
    remindersSkippedActivated: number;
    delivered: number;
    bounced: number;
    complained: number;
    failed: number;
    byTemplate: { template: string; status: string; count: number }[];
  };
  cohort: RetentionMetrics;
  notes: string[];
}

export async function buildAdminRetentionReport(now: Date, days: number): Promise<AdminRetentionReport> {
  const from = new Date(now.getTime() - days * 86_400_000);

  const [startedRows, pendingRows, users, jobGroups, deliveryGroups] = await Promise.all([
    prisma.pendingRegistration.findMany({
      where: { createdAt: { gte: from } },
      select: { email: true },
      distinct: ["email"],
    }),
    prisma.pendingRegistration.findMany({
      where: { method: "email", completedAt: null, expiresAt: { gt: now }, createdAt: { gte: from } },
      select: { email: true },
      distinct: ["email"],
    }),
    prisma.user.findMany({
      where: { createdAt: { gte: from }, signupMethod: { not: null } },
      select: { id: true, orgId: true, createdAt: true, signupMethod: true, org: { select: { activatedAt: true } } },
    }),
    prisma.emailJob.groupBy({
      by: ["template", "status"],
      where: { createdAt: { gte: from } },
      _count: { _all: true },
    }),
    prisma.emailJob.groupBy({
      by: ["deliveryStatus"],
      where: { createdAt: { gte: from }, deliveryStatus: { not: null } },
      _count: { _all: true },
    }),
  ]);

  const userIds = users.map((u) => u.id);
  const orgIds = [...new Set(users.map((u) => u.orgId))];
  // Distinct pending emails that became users are no longer "pending".
  const verifiedEmails = new Set(
    (
      await prisma.user.findMany({
        where: { email: { in: pendingRows.map((p) => p.email) } },
        select: { email: true },
      })
    ).map((u) => u.email.toLowerCase()),
  );

  const [activity, firstProjects, reminders, skippedActivated] = await Promise.all([
    userIds.length
      ? prisma.productEvent.findMany({
          where: { type: "active_day", userId: { in: userIds } },
          select: { userId: true, createdAt: true },
        })
      : Promise.resolve([]),
    orgIds.length
      ? prisma.productEvent.findMany({
          where: { type: "first_project_created", orgId: { in: orgIds } },
          select: { orgId: true, createdAt: true },
        })
      : Promise.resolve([]),
    userIds.length
      ? prisma.emailJob.findMany({
          where: { template: "onboarding_reminder", status: "SENT", userId: { in: userIds } },
          select: { userId: true, sentAt: true },
        })
      : Promise.resolve([]),
    prisma.emailJob.count({
      where: { template: "onboarding_reminder", status: "SKIPPED", skipReason: "activated", createdAt: { gte: from } },
    }),
  ]);

  const activeByUser = new Map<string, Set<string>>();
  for (const a of activity) {
    if (!a.userId) continue;
    const set = activeByUser.get(a.userId) ?? new Set<string>();
    set.add(utcDay(a.createdAt));
    activeByUser.set(a.userId, set);
  }
  const projectByOrg = new Map(firstProjects.map((p) => [p.orgId, p.createdAt]));
  const reminderByUser = new Map(reminders.map((r) => [r.userId, r.sentAt]));

  const rows: RetentionCohortRow[] = users.map((u) => ({
    registeredAt: u.createdAt,
    signupMethod: u.signupMethod === "google" ? "google" : u.signupMethod === "email" ? "email" : null,
    activeDays: [...(activeByUser.get(u.id) ?? [])],
    firstProjectAt: projectByOrg.get(u.orgId) ?? null,
    activatedAt: u.org.activatedAt,
    reminderSentAt: reminderByUser.get(u.id) ?? null,
  }));
  const cohort = computeRetentionMetrics(rows, now);

  const count = (template: string, status: string) =>
    jobGroups.find((g) => g.template === template && g.status === status)?._count._all ?? 0;
  const delivery = (s: string) => deliveryGroups.find((g) => g.deliveryStatus === s)?._count._all ?? 0;

  return {
    window: { from: from.toISOString(), to: now.toISOString(), days },
    registrations: {
      started: startedRows.length,
      verified: users.length,
      pendingVerification: pendingRows.filter((p) => !verifiedEmails.has(p.email.toLowerCase())).length,
      google: cohort.bySignupMethod.google,
      emailPassword: cohort.bySignupMethod.email,
    },
    emails: {
      welcomeSent: count("welcome", "SENT"),
      remindersSent: count("onboarding_reminder", "SENT"),
      remindersSkippedActivated: skippedActivated,
      // Opened / clicked imply delivered.
      delivered: delivery("delivered") + delivery("opened") + delivery("clicked"),
      bounced: delivery("bounced"),
      complained: delivery("complained"),
      failed: delivery("failed") + count("welcome", "FAILED") + count("onboarding_reminder", "FAILED"),
      byTemplate: jobGroups
        .map((g) => ({ template: g.template, status: g.status, count: g._count._all }))
        .sort((a, b) => a.template.localeCompare(b.template) || a.status.localeCompare(b.status)),
    },
    cohort,
    notes: [
      "Cohort: accounts created through verified signup in the window; historical accounts are excluded.",
      "Day-1 return: activity on the UTC day after registration; only users whose day +1 has ended are counted.",
      "Week-1 return: activity on days +7 to +13; only users registered at least 14 days ago are counted.",
      "'Activated after reminder' is observational — without a holdout group it does not show the reminder caused activation.",
    ],
  };
}
