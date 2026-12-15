import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { loadOnboardingStatus } from "@woodcraft/shared";
import type {
  AccountStore,
  ChallengeRecord,
  ChallengeSubject,
  EmailJobRecord,
  NewAccountResult,
  PendingRegistrationRecord,
  RateLimiter,
  UserRecord,
} from "./store";

// MySQL implementation of AccountStore. Race guards are conditional
// UPDATEs (`updateMany` with the precondition in WHERE): InnoDB takes a
// row lock and re-evaluates WHERE against the latest committed row, so of
// N concurrent callers exactly one sees `count === 1`.

const userInclude = { org: { select: { id: true, name: true, slug: true, plan: true } } } as const;

type PrismaUser = Prisma.UserGetPayload<{ include: typeof userInclude }>;

function toUser(u: PrismaUser): UserRecord {
  return {
    id: u.id,
    orgId: u.orgId,
    email: u.email,
    passwordHash: u.passwordHash,
    firstName: u.firstName,
    lastName: u.lastName,
    role: u.role,
    refreshToken: u.refreshToken,
    sessionVersion: u.sessionVersion,
    emailVerifiedAt: u.emailVerifiedAt,
    lastActiveAt: u.lastActiveAt,
    lastLoginAt: u.lastLoginAt,
    signupMethod: u.signupMethod,
    onboardingEmailsEnrolledAt: u.onboardingEmailsEnrolledAt,
    onboardingEmailsOptOutAt: u.onboardingEmailsOptOutAt,
    createdAt: u.createdAt,
    org: u.org,
  };
}

function toPending(p: Prisma.PendingRegistrationGetPayload<object>): PendingRegistrationRecord {
  return {
    id: p.id,
    email: p.email,
    method: p.method === "google" ? "google" : "email",
    passwordHash: p.passwordHash,
    firstName: p.firstName,
    lastName: p.lastName,
    orgName: p.orgName,
    googleSub: p.googleSub,
    emailTrusted: p.emailTrusted,
    expiresAt: p.expiresAt,
    completedAt: p.completedAt,
    createdAt: p.createdAt,
  };
}

function toChallenge(c: Prisma.EmailVerificationChallengeGetPayload<object>): ChallengeRecord {
  return {
    id: c.id,
    purpose: c.purpose === "account_email" ? "account_email" : "registration",
    pendingRegistrationId: c.pendingRegistrationId,
    userId: c.userId,
    email: c.email,
    codeHash: c.codeHash,
    attempts: c.attempts,
    maxAttempts: c.maxAttempts,
    expiresAt: c.expiresAt,
    consumedAt: c.consumedAt,
    invalidatedAt: c.invalidatedAt,
    createdAt: c.createdAt,
  };
}

function toJob(j: Prisma.EmailJobGetPayload<object>): EmailJobRecord {
  return {
    id: j.id,
    userId: j.userId,
    toEmail: j.toEmail,
    template: j.template,
    category: j.category === "security" ? "security" : "onboarding",
    dedupeKey: j.dedupeKey,
    status: j.status as EmailJobRecord["status"],
    scheduledAt: j.scheduledAt,
    attempts: j.attempts,
    maxAttempts: j.maxAttempts,
    lockedAt: j.lockedAt,
    lockedBy: j.lockedBy,
    providerMessageId: j.providerMessageId,
    sentAt: j.sentAt,
    deliveryStatus: j.deliveryStatus,
  };
}

function subjectWhere(subject: ChallengeSubject) {
  return subject.purpose === "registration"
    ? { purpose: subject.purpose, pendingRegistrationId: subject.pendingRegistrationId }
    : { purpose: subject.purpose, userId: subject.userId };
}

function isUniqueViolation(err: unknown): err is Prisma.PrismaClientKnownRequestError {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

class TxAbort extends Error {
  constructor(public readonly reason: Exclude<NewAccountResult, { ok: true }>["reason"]) {
    super(reason);
  }
}

export const prismaAccountStore: AccountStore = {
  // ── Users ────────────────────────────────────────────────────────────
  async findUserByEmail(email) {
    const u = await prisma.user.findUnique({ where: { email }, include: userInclude });
    return u ? toUser(u) : null;
  },

  async findUserById(id) {
    const u = await prisma.user.findUnique({ where: { id }, include: userInclude });
    return u ? toUser(u) : null;
  },

  async setRefreshToken(userId, refreshTokenHash, touchLogin, now) {
    await prisma.user.update({
      where: { id: userId },
      data: { refreshToken: refreshTokenHash, ...(touchLogin ? { lastLoginAt: now } : {}) },
    });
  },

  async markEmailVerified(userId, now) {
    const r = await prisma.user.updateMany({
      where: { id: userId, emailVerifiedAt: null },
      data: { emailVerifiedAt: now },
    });
    return r.count === 1;
  },

  async touchLastActive(userId, now, staleBefore) {
    const r = await prisma.user.updateMany({
      where: { id: userId, OR: [{ lastActiveAt: null }, { lastActiveAt: { lt: staleBefore } }] },
      data: { lastActiveAt: now },
    });
    return r.count === 1;
  },

  async setOnboardingOptOut(userId, now) {
    await prisma.user.updateMany({
      where: { id: userId, onboardingEmailsOptOutAt: null },
      data: { onboardingEmailsOptOutAt: now },
    });
  },

  // ── Registration ─────────────────────────────────────────────────────
  async createPendingRegistration(data) {
    const p = await prisma.pendingRegistration.create({ data });
    return toPending(p);
  },

  async findPendingByTokenHash(clientTokenHash) {
    const p = await prisma.pendingRegistration.findUnique({ where: { clientTokenHash } });
    return p ? toPending(p) : null;
  },

  async createAccountFromPending(input) {
    try {
      const user = await prisma.$transaction(async (tx) => {
        if (input.challengeId) {
          const c = await tx.emailVerificationChallenge.updateMany({
            where: {
              id: input.challengeId,
              pendingRegistrationId: input.pendingRegistrationId,
              consumedAt: null,
              invalidatedAt: null,
              expiresAt: { gt: input.now },
            },
            data: { consumedAt: input.now },
          });
          if (c.count !== 1) throw new TxAbort("challenge_unavailable");
        }
        const p = await tx.pendingRegistration.updateMany({
          where: { id: input.pendingRegistrationId, completedAt: null, expiresAt: { gt: input.now } },
          data: { completedAt: input.now },
        });
        if (p.count !== 1) throw new TxAbort("already_completed");

        if (await tx.user.findUnique({ where: { email: input.email }, select: { id: true } })) {
          throw new TxAbort("email_taken");
        }
        if (input.googleIdentity) {
          const existing = await tx.authIdentity.findUnique({
            where: {
              provider_providerAccountId: { provider: "google", providerAccountId: input.googleIdentity.sub },
            },
            select: { id: true },
          });
          if (existing) throw new TxAbort("identity_taken");
        }

        const org = await tx.organization.create({
          data: {
            name: input.orgName,
            slug: input.orgSlug,
            users: {
              create: {
                email: input.email,
                passwordHash: input.passwordHash,
                firstName: input.firstName,
                lastName: input.lastName,
                role: "owner",
                emailVerifiedAt: input.now,
                signupMethod: input.signupMethod,
                onboardingEmailsEnrolledAt: input.enrollOnboardingEmails ? input.now : null,
              },
            },
          },
          include: { users: { select: { id: true } } },
        });
        const userId = org.users[0]!.id;

        if (input.googleIdentity) {
          await tx.authIdentity.create({
            data: {
              userId,
              provider: "google",
              providerAccountId: input.googleIdentity.sub,
              email: input.googleIdentity.email,
              lastUsedAt: input.now,
            },
          });
        }
        await tx.pendingRegistration.update({
          where: { id: input.pendingRegistrationId },
          data: { completedUserId: userId },
        });
        return tx.user.findUniqueOrThrow({ where: { id: userId }, include: userInclude });
      });
      return { ok: true, user: toUser(user) };
    } catch (err) {
      if (err instanceof TxAbort) return { ok: false, reason: err.reason };
      if (isUniqueViolation(err)) {
        const target = JSON.stringify(err.meta?.target ?? "");
        return { ok: false, reason: target.includes("provider") ? "identity_taken" : "email_taken" };
      }
      throw err;
    }
  },

  // ── Verification challenges ──────────────────────────────────────────
  async replaceChallenge(input) {
    const where = subjectWhere(input.subject);
    const created = await prisma.$transaction(async (tx) => {
      await tx.emailVerificationChallenge.updateMany({
        where: { ...where, consumedAt: null, invalidatedAt: null },
        data: { invalidatedAt: input.now },
      });
      return tx.emailVerificationChallenge.create({
        data: {
          ...where,
          email: input.email,
          codeHash: input.codeHash,
          expiresAt: input.expiresAt,
          maxAttempts: input.maxAttempts,
        },
      });
    });
    return toChallenge(created);
  },

  async findLatestChallenge(subject) {
    const c = await prisma.emailVerificationChallenge.findFirst({
      where: subjectWhere(subject),
      orderBy: { createdAt: "desc" },
    });
    return c ? toChallenge(c) : null;
  },

  async countChallengesSince(subject, since) {
    return prisma.emailVerificationChallenge.count({
      where: { ...subjectWhere(subject), createdAt: { gte: since } },
    });
  },

  async recordChallengeAttempt(challengeId, now) {
    const r = await prisma.emailVerificationChallenge.updateMany({
      where: {
        id: challengeId,
        consumedAt: null,
        invalidatedAt: null,
        expiresAt: { gt: now },
        attempts: { lt: prisma.emailVerificationChallenge.fields.maxAttempts },
      },
      data: { attempts: { increment: 1 } },
    });
    return r.count === 1;
  },

  async consumeChallenge(challengeId, now) {
    const r = await prisma.emailVerificationChallenge.updateMany({
      where: { id: challengeId, consumedAt: null, invalidatedAt: null, expiresAt: { gt: now } },
      data: { consumedAt: now },
    });
    return r.count === 1;
  },

  // ── Password reset ───────────────────────────────────────────────────
  async replaceResetToken(input) {
    await prisma.$transaction([
      prisma.passwordResetToken.updateMany({
        where: { userId: input.userId, usedAt: null, invalidatedAt: null },
        data: { invalidatedAt: input.now },
      }),
      prisma.passwordResetToken.create({
        data: { userId: input.userId, tokenHash: input.tokenHash, expiresAt: input.expiresAt },
      }),
    ]);
  },

  async findResetToken(tokenHash) {
    return prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      select: { id: true, userId: true, expiresAt: true, usedAt: true, invalidatedAt: true },
    });
  },

  async completePasswordReset(input) {
    try {
      const user = await prisma.$transaction(async (tx) => {
        const used = await tx.passwordResetToken.updateMany({
          where: {
            id: input.tokenId,
            userId: input.userId,
            usedAt: null,
            invalidatedAt: null,
            expiresAt: { gt: input.now },
          },
          data: { usedAt: input.now },
        });
        if (used.count !== 1) throw new TxAbort("already_completed");
        await tx.passwordResetToken.updateMany({
          where: { userId: input.userId, usedAt: null, invalidatedAt: null },
          data: { invalidatedAt: input.now },
        });
        const current = await tx.user.findUniqueOrThrow({
          where: { id: input.userId },
          select: { emailVerifiedAt: true },
        });
        return tx.user.update({
          where: { id: input.userId },
          data: {
            passwordHash: input.passwordHash,
            sessionVersion: { increment: 1 },
            refreshToken: null,
            ...(current.emailVerifiedAt ? {} : { emailVerifiedAt: input.now }),
          },
          include: userInclude,
        });
      });
      return toUser(user);
    } catch (err) {
      if (err instanceof TxAbort) return null;
      throw err;
    }
  },

  // ── External identities ──────────────────────────────────────────────
  async findUserByIdentity(provider, providerAccountId) {
    const identity = await prisma.authIdentity.findUnique({
      where: { provider_providerAccountId: { provider, providerAccountId } },
      select: { user: { include: userInclude } },
    });
    return identity ? toUser(identity.user) : null;
  },

  async linkIdentity(input) {
    const existing = await prisma.authIdentity.findUnique({
      where: {
        provider_providerAccountId: { provider: input.provider, providerAccountId: input.providerAccountId },
      },
      select: { userId: true },
    });
    if (existing) return existing.userId === input.userId ? "already_linked" : "identity_taken";
    try {
      await prisma.authIdentity.create({
        data: {
          userId: input.userId,
          provider: input.provider,
          providerAccountId: input.providerAccountId,
          email: input.email,
        },
      });
      return "linked";
    } catch (err) {
      if (isUniqueViolation(err)) {
        const target = JSON.stringify(err.meta?.target ?? "");
        return target.includes("provider_account") ? "identity_taken" : "provider_taken";
      }
      throw err;
    }
  },

  async touchIdentity(provider, providerAccountId, now) {
    await prisma.authIdentity.updateMany({ where: { provider, providerAccountId }, data: { lastUsedAt: now } });
  },

  async hasIdentity(userId, provider) {
    return (await prisma.authIdentity.count({ where: { userId, provider } })) > 0;
  },

  // ── Email jobs ───────────────────────────────────────────────────────
  async createEmailJob(job) {
    try {
      const j = await prisma.emailJob.create({
        data: {
          userId: job.userId,
          toEmail: job.toEmail,
          template: job.template,
          category: job.category,
          dedupeKey: job.dedupeKey,
          status: job.status,
          scheduledAt: job.scheduledAt,
          maxAttempts: job.maxAttempts ?? 5,
          lockedAt: job.lockedAt ?? null,
          lockedBy: job.lockedBy ?? null,
          attempts: job.attempts ?? 0,
        },
      });
      return toJob(j);
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  },

  async findEmailJob(id) {
    const j = await prisma.emailJob.findUnique({ where: { id } });
    return j ? toJob(j) : null;
  },

  async findEmailJobByDedupeKey(dedupeKey) {
    const j = await prisma.emailJob.findUnique({ where: { dedupeKey } });
    return j ? toJob(j) : null;
  },

  async findDueEmailJobIds(now, limit) {
    const rows = await prisma.emailJob.findMany({
      where: { status: "SCHEDULED", scheduledAt: { lte: now } },
      orderBy: { scheduledAt: "asc" },
      take: limit,
      select: { id: true },
    });
    return rows.map((r) => r.id);
  },

  async claimEmailJob(id, workerId, now) {
    const r = await prisma.emailJob.updateMany({
      where: { id, status: "SCHEDULED", scheduledAt: { lte: now } },
      data: { status: "PROCESSING", lockedAt: now, lockedBy: workerId, attempts: { increment: 1 } },
    });
    if (r.count !== 1) return null;
    const j = await prisma.emailJob.findUnique({ where: { id } });
    return j ? toJob(j) : null;
  },

  async recoverStaleEmailJobs(staleBefore, now) {
    const exhausted = await prisma.emailJob.updateMany({
      where: {
        status: "PROCESSING",
        lockedAt: { lt: staleBefore },
        attempts: { gte: prisma.emailJob.fields.maxAttempts },
      },
      data: { status: "FAILED", lockedAt: null, lockedBy: null, lastError: "Abandoned while processing (attempts exhausted)" },
    });
    const retried = await prisma.emailJob.updateMany({
      where: { status: "PROCESSING", lockedAt: { lt: staleBefore } },
      data: { status: "SCHEDULED", scheduledAt: now, lockedAt: null, lockedBy: null, lastError: "Recovered abandoned lock" },
    });
    return exhausted.count + retried.count;
  },

  async finishEmailJob(id, workerId, outcome) {
    const r = await prisma.emailJob.updateMany({
      where: { id, status: "PROCESSING", lockedBy: workerId },
      data: {
        status: outcome.status,
        lockedAt: null,
        lockedBy: null,
        ...(outcome.scheduledAt ? { scheduledAt: outcome.scheduledAt } : {}),
        ...(outcome.lastError !== undefined ? { lastError: outcome.lastError } : {}),
        ...(outcome.skipReason !== undefined ? { skipReason: outcome.skipReason } : {}),
        ...(outcome.variant !== undefined ? { variant: outcome.variant } : {}),
        ...(outcome.providerMessageId !== undefined ? { providerMessageId: outcome.providerMessageId } : {}),
        ...(outcome.sentAt !== undefined ? { sentAt: outcome.sentAt } : {}),
      },
    });
    return r.count === 1;
  },

  async cancelScheduledOnboardingJobs(userId, reason) {
    const r = await prisma.emailJob.updateMany({
      where: { userId, category: "onboarding", status: "SCHEDULED" },
      data: { status: "CANCELLED", skipReason: reason },
    });
    return r.count;
  },

  async findEmailJobByProviderMessageId(providerMessageId) {
    const j = await prisma.emailJob.findFirst({ where: { providerMessageId } });
    return j ? toJob(j) : null;
  },

  async setDeliveryStatus(jobId, expected, next, at) {
    const r = await prisma.emailJob.updateMany({
      where: { id: jobId, deliveryStatus: expected },
      data: { deliveryStatus: next, deliveryStatusAt: at },
    });
    return r.count === 1;
  },

  // ── Webhooks + suppression ───────────────────────────────────────────
  async emailEventExists(providerEventId) {
    return (await prisma.emailEvent.count({ where: { providerEventId } })) > 0;
  },

  async insertEmailEvent(event) {
    try {
      await prisma.emailEvent.create({ data: event });
      return true;
    } catch (err) {
      if (isUniqueViolation(err)) return false;
      throw err;
    }
  },

  async upsertSuppression(email, reason) {
    await prisma.emailSuppression.upsert({
      where: { email },
      create: { email, reason },
      // A complaint outranks a bounce; never downgrade.
      update: reason === "complaint" ? { reason } : {},
    });
  },

  async isSuppressed(email) {
    return (await prisma.emailSuppression.count({ where: { email } })) > 0;
  },

  // ── Onboarding context ───────────────────────────────────────────────
  getOnboardingStatus(orgId) {
    return loadOnboardingStatus(prisma, orgId);
  },

  async findReminderProject(orgId, projectId) {
    const p = await prisma.project.findFirst({
      where: { id: projectId, orgId },
      select: { id: true, name: true, client: { select: { name: true } } },
    });
    return p ? { id: p.id, name: p.name, clientName: p.client?.name ?? null } : null;
  },

  // ── Product activity ─────────────────────────────────────────────────
  async recordProductEvent(event) {
    try {
      await prisma.productEvent.create({
        data: {
          type: event.type,
          userId: event.userId ?? null,
          orgId: event.orgId ?? null,
          dedupeKey: event.dedupeKey ?? null,
          metadata: event.metadata ?? undefined,
          ...(event.createdAt ? { createdAt: event.createdAt } : {}),
        },
      });
      return true;
    } catch (err) {
      if (isUniqueViolation(err)) return false;
      throw err;
    }
  },

  async markOrgActivated(orgId, now) {
    const r = await prisma.organization.updateMany({
      where: { id: orgId, activatedAt: null },
      data: { activatedAt: now },
    });
    return r.count === 1;
  },

  // ── Maintenance ──────────────────────────────────────────────────────
  async purgeExpiredAccountData(now) {
    const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
    const twoDaysAgo = new Date(now.getTime() - 2 * 86_400_000);
    // Completed pending registrations are kept (registration analytics);
    // only abandoned, long-expired ones are purged. Challenges cascade.
    const pending = await prisma.pendingRegistration.deleteMany({
      where: { completedAt: null, expiresAt: { lt: weekAgo } },
    });
    const challenges = await prisma.emailVerificationChallenge.deleteMany({
      where: { expiresAt: { lt: weekAgo } },
    });
    const resetTokens = await prisma.passwordResetToken.deleteMany({ where: { expiresAt: { lt: weekAgo } } });
    const buckets = await prisma.rateLimitBucket.deleteMany({ where: { updatedAt: { lt: twoDaysAgo } } });
    return {
      pendingRegistrations: pending.count,
      challenges: challenges.count,
      resetTokens: resetTokens.count,
      rateLimitBuckets: buckets.count,
    };
  },
};

// Persistent fixed-window rate limiter. One atomic upsert per hit; the
// counter resets when a hit lands in a new window.
export const prismaRateLimiter: RateLimiter = {
  async hit(key, limit, windowSeconds, now) {
    const windowMs = windowSeconds * 1000;
    const windowStart = new Date(Math.floor(now.getTime() / windowMs) * windowMs);
    await prisma.$executeRaw`
      INSERT INTO rate_limit_buckets (bucket_key, window_start, count, updated_at)
      VALUES (${key}, ${windowStart}, 1, ${now})
      ON DUPLICATE KEY UPDATE
        count = IF(window_start = VALUES(window_start), count + 1, 1),
        window_start = VALUES(window_start),
        updated_at = VALUES(updated_at)`;
    const row = await prisma.rateLimitBucket.findUnique({ where: { key }, select: { count: true } });
    const count = row?.count ?? 1;
    const retryAfterSeconds = Math.max(1, Math.ceil((windowStart.getTime() + windowMs - now.getTime()) / 1000));
    return { allowed: count <= limit, retryAfterSeconds };
  },
};
