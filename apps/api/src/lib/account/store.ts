import type { OnboardingStatus } from "@woodcraft/shared";

// Persistence seam for account + email flows. Services depend on this
// intent-named interface; `prisma-store.ts` implements it against MySQL and
// the test suite uses an in-memory implementation with the same atomic
// semantics (conditional updates, unique keys, all-or-nothing creation).
// Every method that guards a race documents the guard.

export interface OrgRecord {
  id: string;
  name: string;
  slug: string;
  plan: string;
}

export interface UserRecord {
  id: string;
  orgId: string;
  email: string;
  passwordHash: string | null;
  firstName: string;
  lastName: string;
  role: string;
  refreshToken: string | null;
  sessionVersion: number;
  emailVerifiedAt: Date | null;
  lastActiveAt: Date | null;
  lastLoginAt: Date | null;
  signupMethod: string | null;
  onboardingEmailsEnrolledAt: Date | null;
  onboardingEmailsOptOutAt: Date | null;
  createdAt: Date;
  org: OrgRecord;
}

export interface PendingRegistrationRecord {
  id: string;
  email: string;
  method: "email" | "google";
  passwordHash: string | null;
  firstName: string | null;
  lastName: string | null;
  orgName: string | null;
  googleSub: string | null;
  emailTrusted: boolean;
  expiresAt: Date;
  completedAt: Date | null;
  createdAt: Date;
}

export type ChallengePurpose = "registration" | "account_email";

export type ChallengeSubject =
  | { purpose: "registration"; pendingRegistrationId: string }
  | { purpose: "account_email"; userId: string };

export interface ChallengeRecord {
  id: string;
  purpose: ChallengePurpose;
  pendingRegistrationId: string | null;
  userId: string | null;
  email: string;
  codeHash: string;
  attempts: number;
  maxAttempts: number;
  expiresAt: Date;
  consumedAt: Date | null;
  invalidatedAt: Date | null;
  createdAt: Date;
}

export interface ResetTokenRecord {
  id: string;
  userId: string;
  expiresAt: Date;
  usedAt: Date | null;
  invalidatedAt: Date | null;
}

export type EmailJobStatus = "SCHEDULED" | "PROCESSING" | "SENT" | "FAILED" | "SKIPPED" | "CANCELLED";
export type EmailCategory = "onboarding" | "security";

export interface EmailJobRecord {
  id: string;
  userId: string | null;
  toEmail: string;
  template: string;
  category: EmailCategory;
  dedupeKey: string;
  status: EmailJobStatus;
  scheduledAt: Date;
  attempts: number;
  maxAttempts: number;
  lockedAt: Date | null;
  lockedBy: string | null;
  providerMessageId: string | null;
  sentAt: Date | null;
  deliveryStatus: string | null;
}

export interface NewEmailJob {
  userId: string | null;
  toEmail: string;
  template: string;
  category: EmailCategory;
  dedupeKey: string;
  status: EmailJobStatus;
  scheduledAt: Date;
  maxAttempts?: number;
  /** Only for jobs created already-claimed (security sends). */
  lockedAt?: Date | null;
  lockedBy?: string | null;
  attempts?: number;
}

export interface JobOutcome {
  status: EmailJobStatus;
  /** Next attempt time when status returns to SCHEDULED (retry). */
  scheduledAt?: Date;
  lastError?: string | null;
  skipReason?: string | null;
  variant?: string | null;
  providerMessageId?: string | null;
  sentAt?: Date | null;
}

export interface NewAccountInput {
  now: Date;
  pendingRegistrationId: string;
  /** Challenge consumed in the SAME transaction (null for trusted Google). */
  challengeId: string | null;
  email: string;
  passwordHash: string | null;
  firstName: string;
  lastName: string;
  orgName: string;
  orgSlug: string;
  signupMethod: "email" | "google";
  enrollOnboardingEmails: boolean;
  googleIdentity: { sub: string; email: string } | null;
}

export type NewAccountResult =
  | { ok: true; user: UserRecord }
  | { ok: false; reason: "already_completed" | "challenge_unavailable" | "email_taken" | "identity_taken" };

export interface ProductEventInput {
  type: string;
  userId?: string | null;
  orgId?: string | null;
  /** When set, the event is recorded at most once for this key. */
  dedupeKey?: string | null;
  metadata?: Record<string, string | number | boolean> | null;
  createdAt?: Date;
}

export interface ReminderProjectRecord {
  id: string;
  name: string;
  clientName: string | null;
}

export interface WebhookEventInput {
  providerEventId: string;
  type: string;
  providerMessageId: string | null;
  emailJobId: string | null;
  email: string | null;
  detail: string | null;
  occurredAt: Date;
}

export interface AccountStore {
  // ── Users ────────────────────────────────────────────────────────────
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;
  /** Stores the hashed refresh token. `touchLogin` also stamps lastLoginAt. */
  setRefreshToken(userId: string, refreshTokenHash: string | null, touchLogin: boolean, now: Date): Promise<void>;
  /** Sets emailVerifiedAt only if still NULL. Returns true if it changed. */
  markEmailVerified(userId: string, now: Date): Promise<boolean>;
  /** Updates lastActiveAt only if NULL or older than `staleBefore`
   *  (write throttling). Returns true when written. */
  touchLastActive(userId: string, now: Date, staleBefore: Date): Promise<boolean>;
  setOnboardingOptOut(userId: string, now: Date): Promise<void>;

  // ── Registration ─────────────────────────────────────────────────────
  createPendingRegistration(
    data: Omit<PendingRegistrationRecord, "id" | "completedAt" | "createdAt"> & { clientTokenHash: string },
  ): Promise<PendingRegistrationRecord>;
  findPendingByTokenHash(clientTokenHash: string): Promise<PendingRegistrationRecord | null>;
  /** One transaction: consume the challenge (if any) with a conditional
   *  update, mark the pending registration completed with a conditional
   *  update, then create Organization + owner User (+ Google identity).
   *  Any guard failing rolls everything back — exactly-once creation. */
  createAccountFromPending(input: NewAccountInput): Promise<NewAccountResult>;

  // ── Verification challenges ──────────────────────────────────────────
  /** Invalidates every live challenge for the subject, then inserts a new
   *  one — "a new code invalidates previous codes". */
  replaceChallenge(input: {
    subject: ChallengeSubject;
    email: string;
    codeHash: string;
    expiresAt: Date;
    maxAttempts: number;
    now: Date;
  }): Promise<ChallengeRecord>;
  /** Most recent challenge for the subject (live or not). */
  findLatestChallenge(subject: ChallengeSubject): Promise<ChallengeRecord | null>;
  /** Number of challenges created for the subject since `since`. */
  countChallengesSince(subject: ChallengeSubject, since: Date): Promise<number>;
  /** Atomically increments attempts iff the challenge is live and under
   *  its attempt limit. Returns false when no attempt may be made. */
  recordChallengeAttempt(challengeId: string, now: Date): Promise<boolean>;
  /** Conditional consume (live → consumed). True for exactly one caller. */
  consumeChallenge(challengeId: string, now: Date): Promise<boolean>;

  // ── Password reset ───────────────────────────────────────────────────
  /** Invalidates the user's live tokens, then stores the new hash. */
  replaceResetToken(input: { userId: string; tokenHash: string; expiresAt: Date; now: Date }): Promise<void>;
  findResetToken(tokenHash: string): Promise<ResetTokenRecord | null>;
  /** One transaction: conditionally mark the token used (fails if already
   *  used/invalidated/expired), set the new password hash, bump
   *  sessionVersion, clear the refresh token, stamp emailVerifiedAt if
   *  NULL (the emailed link proved ownership) and invalidate the user's
   *  other reset tokens. Returns the updated user or null. */
  completePasswordReset(input: {
    tokenId: string;
    userId: string;
    passwordHash: string;
    now: Date;
  }): Promise<UserRecord | null>;

  // ── External identities ──────────────────────────────────────────────
  findUserByIdentity(provider: string, providerAccountId: string): Promise<UserRecord | null>;
  linkIdentity(input: {
    userId: string;
    provider: string;
    providerAccountId: string;
    email: string;
  }): Promise<"linked" | "already_linked" | "identity_taken" | "provider_taken">;
  touchIdentity(provider: string, providerAccountId: string, now: Date): Promise<void>;
  hasIdentity(userId: string, provider: string): Promise<boolean>;

  // ── Email jobs ───────────────────────────────────────────────────────
  /** Inserts a job; returns null when `dedupeKey` already exists. */
  createEmailJob(job: NewEmailJob): Promise<EmailJobRecord | null>;
  findEmailJob(id: string): Promise<EmailJobRecord | null>;
  findEmailJobByDedupeKey(dedupeKey: string): Promise<EmailJobRecord | null>;
  findDueEmailJobIds(now: Date, limit: number): Promise<string[]>;
  /** SCHEDULED → PROCESSING with attempts+1, iff still SCHEDULED and due.
   *  Exactly one concurrent worker wins. */
  claimEmailJob(id: string, workerId: string, now: Date): Promise<EmailJobRecord | null>;
  /** PROCESSING jobs locked before `staleBefore` (crashed worker) go back
   *  to SCHEDULED; ones out of attempts go to FAILED. Returns count. */
  recoverStaleEmailJobs(staleBefore: Date, now: Date): Promise<number>;
  /** Writes the outcome iff the job is still PROCESSING under `workerId`. */
  finishEmailJob(id: string, workerId: string, outcome: JobOutcome): Promise<boolean>;
  /** Cancels SCHEDULED onboarding jobs for a user (e.g. unsubscribe). */
  cancelScheduledOnboardingJobs(userId: string, reason: string): Promise<number>;
  findEmailJobByProviderMessageId(providerMessageId: string): Promise<EmailJobRecord | null>;
  /** Writes deliveryStatus iff the stored value still equals `expected`
   *  (compare-and-set so concurrent webhooks can't regress it). */
  setDeliveryStatus(jobId: string, expected: string | null, next: string, at: Date): Promise<boolean>;

  // ── Webhooks + suppression ───────────────────────────────────────────
  emailEventExists(providerEventId: string): Promise<boolean>;
  /** Inserts the event; false when providerEventId was already processed. */
  insertEmailEvent(event: WebhookEventInput): Promise<boolean>;
  upsertSuppression(email: string, reason: string): Promise<void>;
  isSuppressed(email: string): Promise<boolean>;

  // ── Onboarding context ───────────────────────────────────────────────
  getOnboardingStatus(orgId: string): Promise<OnboardingStatus>;
  /** Org-scoped project lookup (null when deleted / other org). */
  findReminderProject(orgId: string, projectId: string): Promise<ReminderProjectRecord | null>;

  // ── Product activity ─────────────────────────────────────────────────
  /** Returns false when `dedupeKey` was already recorded. */
  recordProductEvent(event: ProductEventInput): Promise<boolean>;
  /** Sets organizations.activated_at iff NULL. True for the first caller. */
  markOrgActivated(orgId: string, now: Date): Promise<boolean>;

  // ── Maintenance ──────────────────────────────────────────────────────
  purgeExpiredAccountData(now: Date): Promise<Record<string, number>>;
}

export interface RateLimiter {
  /** Counts one hit against `key` in a fixed window. */
  hit(key: string, limit: number, windowSeconds: number, now: Date): Promise<{ allowed: boolean; retryAfterSeconds: number }>;
}
