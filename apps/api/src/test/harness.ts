import { deriveOnboardingStatus } from "@woodcraft/shared";
import type { AccountDeps } from "@/lib/account/deps";
import type { GoogleIdentityClaims, GoogleTokenVerifier } from "@/lib/account/google-verifier";
import type {
  AccountStore,
  ChallengeRecord,
  ChallengeSubject,
  EmailJobRecord,
  PendingRegistrationRecord,
  RateLimiter,
  UserRecord,
} from "@/lib/account/store";
import { EmailSendError, type EmailProvider, type OutgoingEmail } from "@/lib/email/provider";
import { silentLogger } from "@/lib/log";

// In-memory AccountStore for service tests. Each method that guards a race
// in MySQL (conditional UPDATE, unique key, transaction) performs its
// check-and-write with NO await in between, which gives the same
// "exactly one concurrent caller wins" semantics in single-threaded JS.

let seq = 0;
const id = (p: string) => `${p}${(++seq).toString().padStart(6, "0")}abcdef`;

interface ResetRow {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  invalidatedAt: Date | null;
}
interface JobRow extends EmailJobRecord {
  lastError: string | null;
  skipReason: string | null;
  variant: string | null;
  createdAt: Date;
}
interface OrgData {
  clients: { id: string; name: string }[];
  projects: { id: string; name: string; clientId: string; createdAt: number }[];
  rooms: { id: string; projectId: string; createdAt: number }[];
  cabinets: { id: string; roomId: string }[];
}

export class MemoryStore implements AccountStore {
  users: UserRecord[] = [];
  pending: (PendingRegistrationRecord & { clientTokenHash: string; completedUserId: string | null })[] = [];
  challenges: ChallengeRecord[] = [];
  resets: ResetRow[] = [];
  identities: { userId: string; provider: string; providerAccountId: string; email: string; lastUsedAt: Date | null }[] = [];
  jobs: JobRow[] = [];
  events: { providerEventId: string; type: string; emailJobId: string | null; detail: string | null }[] = [];
  suppressions = new Map<string, string>();
  productEvents: { type: string; userId: string | null; orgId: string | null; dedupeKey: string | null; metadata: unknown; createdAt: Date }[] = [];
  orgActivatedAt = new Map<string, Date>();
  orgData = new Map<string, OrgData>();
  /** Test hook: make the next N finishEmailJob calls fail (DB write error). */
  failFinishWrites = 0;

  constructor(private readonly clock: () => Date) {}

  // ── Test helpers ───────────────────────────────────────────────────
  seedUser(partial: Partial<UserRecord> & { email: string }): UserRecord {
    const orgId = partial.orgId ?? id("org");
    const user: UserRecord = {
      id: id("usr"),
      orgId,
      passwordHash: null,
      firstName: "Pat",
      lastName: "Legacy",
      role: "owner",
      refreshToken: null,
      sessionVersion: 0,
      emailVerifiedAt: null,
      lastActiveAt: null,
      lastLoginAt: null,
      signupMethod: null,
      onboardingEmailsEnrolledAt: null,
      onboardingEmailsOptOutAt: null,
      createdAt: this.clock(),
      org: { id: orgId, name: "Legacy Shop", slug: "legacy-shop", plan: "starter" },
      ...partial,
    };
    this.users.push(user);
    return user;
  }

  data(orgId: string): OrgData {
    let d = this.orgData.get(orgId);
    if (!d) {
      d = { clients: [], projects: [], rooms: [], cabinets: [] };
      this.orgData.set(orgId, d);
    }
    return d;
  }

  addProject(orgId: string, name: string, clientName = "Client"): string {
    const d = this.data(orgId);
    const clientId = id("cli");
    d.clients.push({ id: clientId, name: clientName });
    const projectId = id("prj");
    d.projects.push({ id: projectId, name, clientId, createdAt: this.clock().getTime() + seq });
    d.rooms.push({ id: id("room"), projectId, createdAt: this.clock().getTime() });
    return projectId;
  }

  addCabinet(orgId: string): void {
    const d = this.data(orgId);
    const room = d.rooms[0];
    if (!room) throw new Error("no room");
    d.cabinets.push({ id: id("cab"), roomId: room.id });
  }

  deleteProject(orgId: string, projectId: string): void {
    const d = this.data(orgId);
    d.projects = d.projects.filter((p) => p.id !== projectId);
    const roomIds = new Set(d.rooms.filter((r) => r.projectId === projectId).map((r) => r.id));
    d.rooms = d.rooms.filter((r) => !roomIds.has(r.id));
    d.cabinets = d.cabinets.filter((c) => !roomIds.has(c.roomId));
  }

  private live(c: ChallengeRecord, now: Date) {
    return !c.consumedAt && !c.invalidatedAt && c.expiresAt.getTime() > now.getTime();
  }

  private matches(c: ChallengeRecord, s: ChallengeSubject) {
    return s.purpose === "registration"
      ? c.purpose === s.purpose && c.pendingRegistrationId === s.pendingRegistrationId
      : c.purpose === s.purpose && c.userId === s.userId;
  }

  private copyUser(u: UserRecord): UserRecord {
    return { ...u, org: { ...u.org } };
  }

  // ── Users ──────────────────────────────────────────────────────────
  async findUserByEmail(email: string) {
    // Case-insensitive like the utf8mb4_unicode_ci column.
    const u = this.users.find((x) => x.email.toLowerCase() === email.toLowerCase());
    return u ? this.copyUser(u) : null;
  }
  async findUserById(userId: string) {
    const u = this.users.find((x) => x.id === userId);
    return u ? this.copyUser(u) : null;
  }
  async setRefreshToken(userId: string, hash: string | null, touchLogin: boolean, now: Date) {
    const u = this.users.find((x) => x.id === userId)!;
    u.refreshToken = hash;
    if (touchLogin) u.lastLoginAt = now;
  }
  async markEmailVerified(userId: string, now: Date) {
    const u = this.users.find((x) => x.id === userId);
    if (!u || u.emailVerifiedAt) return false;
    u.emailVerifiedAt = now;
    return true;
  }
  async touchLastActive(userId: string, now: Date, staleBefore: Date) {
    const u = this.users.find((x) => x.id === userId);
    if (!u || (u.lastActiveAt && u.lastActiveAt >= staleBefore)) return false;
    u.lastActiveAt = now;
    return true;
  }
  async setOnboardingOptOut(userId: string, now: Date) {
    const u = this.users.find((x) => x.id === userId);
    if (u && !u.onboardingEmailsOptOutAt) u.onboardingEmailsOptOutAt = now;
  }

  // ── Registration ───────────────────────────────────────────────────
  async createPendingRegistration(data: Parameters<AccountStore["createPendingRegistration"]>[0]) {
    const row = { ...data, id: id("pnd"), completedAt: null, completedUserId: null, createdAt: this.clock() };
    this.pending.push(row);
    return { ...row };
  }
  async findPendingByTokenHash(hash: string) {
    const p = this.pending.find((x) => x.clientTokenHash === hash);
    return p ? { ...p } : null;
  }
  async createAccountFromPending(input: Parameters<AccountStore["createAccountFromPending"]>[0]) {
    // Validate everything first, then mutate — no await = atomic.
    const challenge = input.challengeId ? this.challenges.find((c) => c.id === input.challengeId) : null;
    if (input.challengeId && (!challenge || challenge.pendingRegistrationId !== input.pendingRegistrationId || !this.live(challenge, input.now))) {
      return { ok: false as const, reason: "challenge_unavailable" as const };
    }
    const pending = this.pending.find((p) => p.id === input.pendingRegistrationId);
    if (!pending || pending.completedAt || pending.expiresAt <= input.now) {
      return { ok: false as const, reason: "already_completed" as const };
    }
    if (this.users.some((u) => u.email.toLowerCase() === input.email.toLowerCase())) {
      return { ok: false as const, reason: "email_taken" as const };
    }
    if (input.googleIdentity && this.identities.some((i) => i.provider === "google" && i.providerAccountId === input.googleIdentity!.sub)) {
      return { ok: false as const, reason: "identity_taken" as const };
    }
    if (challenge) challenge.consumedAt = input.now;
    pending.completedAt = input.now;
    const orgId = id("org");
    const user = this.seedUser({
      orgId,
      email: input.email,
      passwordHash: input.passwordHash,
      firstName: input.firstName,
      lastName: input.lastName,
      role: "owner",
      emailVerifiedAt: input.now,
      signupMethod: input.signupMethod,
      onboardingEmailsEnrolledAt: input.enrollOnboardingEmails ? input.now : null,
      createdAt: input.now,
      org: { id: orgId, name: input.orgName, slug: input.orgSlug, plan: "starter" },
    });
    if (input.googleIdentity) {
      this.identities.push({ userId: user.id, provider: "google", providerAccountId: input.googleIdentity.sub, email: input.googleIdentity.email, lastUsedAt: input.now });
    }
    pending.completedUserId = user.id;
    return { ok: true as const, user: this.copyUser(user) };
  }

  // ── Challenges ─────────────────────────────────────────────────────
  async replaceChallenge(input: Parameters<AccountStore["replaceChallenge"]>[0]) {
    for (const c of this.challenges) {
      if (this.matches(c, input.subject) && !c.consumedAt && !c.invalidatedAt) c.invalidatedAt = input.now;
    }
    const c: ChallengeRecord = {
      id: id("chl"),
      purpose: input.subject.purpose,
      pendingRegistrationId: input.subject.purpose === "registration" ? input.subject.pendingRegistrationId : null,
      userId: input.subject.purpose === "account_email" ? input.subject.userId : null,
      email: input.email,
      codeHash: input.codeHash,
      attempts: 0,
      maxAttempts: input.maxAttempts,
      expiresAt: input.expiresAt,
      consumedAt: null,
      invalidatedAt: null,
      createdAt: input.now,
    };
    this.challenges.push(c);
    return { ...c };
  }
  async findLatestChallenge(subject: ChallengeSubject) {
    const list = this.challenges.filter((c) => this.matches(c, subject));
    const c = list[list.length - 1];
    return c ? { ...c } : null;
  }
  async countChallengesSince(subject: ChallengeSubject, since: Date) {
    return this.challenges.filter((c) => this.matches(c, subject) && c.createdAt >= since).length;
  }
  async recordChallengeAttempt(challengeId: string, now: Date) {
    const c = this.challenges.find((x) => x.id === challengeId);
    if (!c || !this.live(c, now) || c.attempts >= c.maxAttempts) return false;
    c.attempts++;
    return true;
  }
  async consumeChallenge(challengeId: string, now: Date) {
    const c = this.challenges.find((x) => x.id === challengeId);
    if (!c || !this.live(c, now)) return false;
    c.consumedAt = now;
    return true;
  }

  // ── Reset tokens ───────────────────────────────────────────────────
  async replaceResetToken(input: { userId: string; tokenHash: string; expiresAt: Date; now: Date }) {
    for (const r of this.resets) if (r.userId === input.userId && !r.usedAt && !r.invalidatedAt) r.invalidatedAt = input.now;
    this.resets.push({ id: id("rst"), userId: input.userId, tokenHash: input.tokenHash, expiresAt: input.expiresAt, usedAt: null, invalidatedAt: null });
  }
  async findResetToken(tokenHash: string) {
    const r = this.resets.find((x) => x.tokenHash === tokenHash);
    return r ? { id: r.id, userId: r.userId, expiresAt: r.expiresAt, usedAt: r.usedAt, invalidatedAt: r.invalidatedAt } : null;
  }
  async completePasswordReset(input: { tokenId: string; userId: string; passwordHash: string; now: Date }) {
    const r = this.resets.find((x) => x.id === input.tokenId && x.userId === input.userId);
    if (!r || r.usedAt || r.invalidatedAt || r.expiresAt <= input.now) return null;
    r.usedAt = input.now;
    for (const o of this.resets) if (o.userId === input.userId && !o.usedAt && !o.invalidatedAt) o.invalidatedAt = input.now;
    const u = this.users.find((x) => x.id === input.userId)!;
    u.passwordHash = input.passwordHash;
    u.sessionVersion += 1;
    u.refreshToken = null;
    u.emailVerifiedAt ??= input.now;
    return this.copyUser(u);
  }

  // ── Identities ─────────────────────────────────────────────────────
  async findUserByIdentity(provider: string, sub: string) {
    const i = this.identities.find((x) => x.provider === provider && x.providerAccountId === sub);
    return i ? this.findUserById(i.userId) : null;
  }
  async linkIdentity(input: { userId: string; provider: string; providerAccountId: string; email: string }) {
    const existing = this.identities.find((x) => x.provider === input.provider && x.providerAccountId === input.providerAccountId);
    if (existing) return existing.userId === input.userId ? ("already_linked" as const) : ("identity_taken" as const);
    if (this.identities.some((x) => x.userId === input.userId && x.provider === input.provider)) return "provider_taken" as const;
    this.identities.push({ ...input, lastUsedAt: null });
    return "linked" as const;
  }
  async touchIdentity(provider: string, sub: string, now: Date) {
    const i = this.identities.find((x) => x.provider === provider && x.providerAccountId === sub);
    if (i) i.lastUsedAt = now;
  }
  async hasIdentity(userId: string, provider: string) {
    return this.identities.some((x) => x.userId === userId && x.provider === provider);
  }

  // ── Email jobs ─────────────────────────────────────────────────────
  private copyJob(j: JobRow): EmailJobRecord {
    return { ...j };
  }
  async createEmailJob(job: Parameters<AccountStore["createEmailJob"]>[0]) {
    if (this.jobs.some((j) => j.dedupeKey === job.dedupeKey)) return null;
    const row: JobRow = {
      id: id("job"),
      userId: job.userId,
      toEmail: job.toEmail,
      template: job.template,
      category: job.category,
      dedupeKey: job.dedupeKey,
      status: job.status,
      scheduledAt: job.scheduledAt,
      attempts: job.attempts ?? 0,
      maxAttempts: job.maxAttempts ?? 5,
      lockedAt: job.lockedAt ?? null,
      lockedBy: job.lockedBy ?? null,
      providerMessageId: null,
      sentAt: null,
      deliveryStatus: null,
      lastError: null,
      skipReason: null,
      variant: null,
      createdAt: this.clock(),
    };
    this.jobs.push(row);
    return this.copyJob(row);
  }
  async findEmailJob(jobId: string) {
    const j = this.jobs.find((x) => x.id === jobId);
    return j ? this.copyJob(j) : null;
  }
  async findEmailJobByDedupeKey(key: string) {
    const j = this.jobs.find((x) => x.dedupeKey === key);
    return j ? this.copyJob(j) : null;
  }
  async findDueEmailJobIds(now: Date, limit: number) {
    return this.jobs
      .filter((j) => j.status === "SCHEDULED" && j.scheduledAt <= now)
      .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime())
      .slice(0, limit)
      .map((j) => j.id);
  }
  async claimEmailJob(jobId: string, workerId: string, now: Date) {
    const j = this.jobs.find((x) => x.id === jobId);
    if (!j || j.status !== "SCHEDULED" || j.scheduledAt > now) return null;
    j.status = "PROCESSING";
    j.lockedAt = now;
    j.lockedBy = workerId;
    j.attempts++;
    return this.copyJob(j);
  }
  async recoverStaleEmailJobs(staleBefore: Date, now: Date) {
    let n = 0;
    for (const j of this.jobs) {
      if (j.status !== "PROCESSING" || !j.lockedAt || j.lockedAt >= staleBefore) continue;
      n++;
      j.lockedAt = null;
      j.lockedBy = null;
      if (j.attempts >= j.maxAttempts) j.status = "FAILED";
      else {
        j.status = "SCHEDULED";
        j.scheduledAt = now;
      }
    }
    return n;
  }
  async finishEmailJob(jobId: string, workerId: string, o: Parameters<AccountStore["finishEmailJob"]>[2]) {
    if (this.failFinishWrites > 0) {
      this.failFinishWrites--;
      throw new Error("simulated DB failure");
    }
    const j = this.jobs.find((x) => x.id === jobId);
    if (!j || j.status !== "PROCESSING" || j.lockedBy !== workerId) return false;
    j.status = o.status;
    j.lockedAt = null;
    j.lockedBy = null;
    if (o.scheduledAt) j.scheduledAt = o.scheduledAt;
    if (o.lastError !== undefined) j.lastError = o.lastError;
    if (o.skipReason !== undefined) j.skipReason = o.skipReason;
    if (o.variant !== undefined) j.variant = o.variant;
    if (o.providerMessageId !== undefined) j.providerMessageId = o.providerMessageId;
    if (o.sentAt !== undefined) j.sentAt = o.sentAt;
    return true;
  }
  async cancelScheduledOnboardingJobs(userId: string, reason: string) {
    let n = 0;
    for (const j of this.jobs) {
      if (j.userId === userId && j.category === "onboarding" && j.status === "SCHEDULED") {
        j.status = "CANCELLED";
        j.skipReason = reason;
        n++;
      }
    }
    return n;
  }
  async findEmailJobByProviderMessageId(mid: string) {
    const j = this.jobs.find((x) => x.providerMessageId === mid);
    return j ? this.copyJob(j) : null;
  }
  async setDeliveryStatus(jobId: string, expected: string | null, next: string) {
    const j = this.jobs.find((x) => x.id === jobId);
    if (!j || j.deliveryStatus !== expected) return false;
    j.deliveryStatus = next;
    return true;
  }

  // ── Webhooks / suppression ─────────────────────────────────────────
  async emailEventExists(eid: string) {
    return this.events.some((e) => e.providerEventId === eid);
  }
  async insertEmailEvent(e: Parameters<AccountStore["insertEmailEvent"]>[0]) {
    if (this.events.some((x) => x.providerEventId === e.providerEventId)) return false;
    this.events.push({ providerEventId: e.providerEventId, type: e.type, emailJobId: e.emailJobId, detail: e.detail });
    return true;
  }
  async upsertSuppression(email: string, reason: string) {
    const cur = this.suppressions.get(email);
    if (!cur || reason === "complaint") this.suppressions.set(email, reason);
  }
  async isSuppressed(email: string) {
    return this.suppressions.has(email.toLowerCase());
  }

  // ── Onboarding context ─────────────────────────────────────────────
  async getOnboardingStatus(orgId: string) {
    const d = this.data(orgId);
    const first = [...d.projects].sort((a, b) => a.createdAt - b.createdAt)[0] ?? null;
    const firstRoom = first ? d.rooms.find((r) => r.projectId === first.id) ?? null : null;
    return deriveOnboardingStatus({
      counts: { clients: d.clients.length, projects: d.projects.length, rooms: d.rooms.length, cabinets: d.cabinets.length },
      firstProject: first ? { id: first.id, name: first.name } : null,
      firstRoomId: firstRoom?.id ?? null,
    });
  }
  async findReminderProject(orgId: string, projectId: string) {
    const d = this.data(orgId);
    const p = d.projects.find((x) => x.id === projectId);
    if (!p) return null;
    return { id: p.id, name: p.name, clientName: d.clients.find((c) => c.id === p.clientId)?.name ?? null };
  }

  // ── Product activity ───────────────────────────────────────────────
  async recordProductEvent(e: Parameters<AccountStore["recordProductEvent"]>[0]) {
    if (e.dedupeKey && this.productEvents.some((x) => x.dedupeKey === e.dedupeKey)) return false;
    this.productEvents.push({
      type: e.type,
      userId: e.userId ?? null,
      orgId: e.orgId ?? null,
      dedupeKey: e.dedupeKey ?? null,
      metadata: e.metadata ?? null,
      createdAt: e.createdAt ?? this.clock(),
    });
    return true;
  }
  async markOrgActivated(orgId: string, now: Date) {
    if (this.orgActivatedAt.has(orgId)) return false;
    this.orgActivatedAt.set(orgId, now);
    return true;
  }
  async purgeExpiredAccountData() {
    return {};
  }
}

export class MemoryLimiter implements RateLimiter {
  buckets = new Map<string, { start: number; count: number }>();
  async hit(key: string, limit: number, windowSeconds: number, now: Date) {
    const w = windowSeconds * 1000;
    const start = Math.floor(now.getTime() / w) * w;
    const b = this.buckets.get(key);
    const next = b && b.start === start ? { start, count: b.count + 1 } : { start, count: 1 };
    this.buckets.set(key, next);
    return { allowed: next.count <= limit, retryAfterSeconds: Math.ceil((start + w - now.getTime()) / 1000) };
  }
}

export interface SentEmail extends OutgoingEmail {
  idempotencyKey: string;
}

/** Records sends; can be told to fail. Honours idempotency keys like the
 *  real provider (same key → same message id, no second delivery). */
export class FakeEmailProvider implements EmailProvider {
  sent: SentEmail[] = [];
  attempts: SentEmail[] = [];
  private byKey = new Map<string, string>();
  failures: EmailSendError[] = [];

  failNext(retryable: boolean, times = 1) {
    for (let i = 0; i < times; i++) this.failures.push(new EmailSendError("provider down", retryable));
  }

  async send(email: OutgoingEmail, opts: { idempotencyKey: string }) {
    this.attempts.push({ ...email, idempotencyKey: opts.idempotencyKey });
    const f = this.failures.shift();
    if (f) throw f;
    const existing = this.byKey.get(opts.idempotencyKey);
    if (existing) return { providerMessageId: existing };
    const mid = `msg_${this.sent.length + 1}`;
    this.byKey.set(opts.idempotencyKey, mid);
    this.sent.push({ ...email, idempotencyKey: opts.idempotencyKey });
    return { providerMessageId: mid };
  }

  last(): SentEmail {
    const e = this.sent[this.sent.length - 1];
    if (!e) throw new Error("no email sent");
    return e;
  }

  codeFromLast(): string {
    const m = this.last().text.match(/\b(\d{3}) (\d{3})\b/);
    if (!m) throw new Error("no code in email");
    return `${m[1]}${m[2]}`;
  }
}

export class FakeGoogle implements GoogleTokenVerifier {
  tokens = new Map<string, Partial<GoogleIdentityClaims>>();
  async verify(token: string): Promise<GoogleIdentityClaims> {
    const c = this.tokens.get(token);
    if (!c) throw new Error("invalid signature");
    return {
      sub: "sub-default",
      email: "someone@gmail.com",
      emailVerified: true,
      hostedDomain: null,
      givenName: "Gina",
      familyName: "Google",
      nonce: null,
      ...c,
    };
  }
}

export interface Harness {
  deps: AccountDeps;
  store: MemoryStore;
  email: FakeEmailProvider;
  google: FakeGoogle;
  limiter: MemoryLimiter;
  clock: { now: Date; advance(ms: number): void };
}

export function createHarness(opts: { onboardingEmails?: boolean } = {}): Harness {
  const clock = {
    now: new Date("2026-12-01T15:00:00.000Z"),
    advance(ms: number) {
      this.now = new Date(this.now.getTime() + ms);
    },
  };
  const store = new MemoryStore(() => clock.now);
  const email = new FakeEmailProvider();
  const google = new FakeGoogle();
  const limiter = new MemoryLimiter();
  const deps: AccountDeps = {
    store,
    limiter,
    email,
    google,
    // Cheap, deterministic "hash" — bcrypt itself isn't under test here.
    hasher: {
      hash: async (p) => `hashed:${p}`,
      compare: async (p, h) => h === `hashed:${p}`,
      dummyHash: async () => "hashed:\u0000dummy",
    },
    secret: process.env.EMAIL_VERIFICATION_SECRET!,
    appUrl: "https://app.cabinetflow.test",
    apiUrl: "https://api.cabinetflow.test",
    onboardingEmails: opts.onboardingEmails ?? true,
    now: () => clock.now,
    log: silentLogger,
  };
  return { deps, store, email, google, limiter, clock };
}

export const MIN = 60_000;
export const HOUR = 3_600_000;
