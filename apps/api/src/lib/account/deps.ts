import { comparePassword, dummyPasswordHash, hashPassword } from "@/lib/auth";
import { getEmailProvider, type EmailProvider } from "@/lib/email/provider";
import { log, type Logger } from "@/lib/log";
import {
  getApiPublicUrl,
  getAppUrl,
  getVerificationSecret,
  onboardingEmailsEnabled,
} from "@/lib/server-config";
import { GoogleAuthLibraryVerifier, type GoogleTokenVerifier } from "./google-verifier";
import { prismaAccountStore, prismaRateLimiter } from "./prisma-store";
import type { AccountStore, RateLimiter } from "./store";

// Everything an account / email service needs, injected so tests can swap
// the database, provider, Google verifier and clock.

export interface PasswordHasher {
  hash(plain: string): Promise<string>;
  compare(plain: string, hash: string): Promise<boolean>;
  /** A valid hash of an unguessable value, for constant-time misses. */
  dummyHash(): Promise<string>;
}

export interface AccountDeps {
  store: AccountStore;
  limiter: RateLimiter;
  email: EmailProvider;
  google: GoogleTokenVerifier;
  hasher: PasswordHasher;
  /** HMAC key for codes, unsubscribe tokens, rate-limit identifiers. */
  secret: string;
  /** Trusted web origin for every emailed link. */
  appUrl: string;
  /** Trusted API origin (one-click unsubscribe). */
  apiUrl: string;
  onboardingEmails: boolean;
  postalAddress?: string;
  now(): Date;
  log: Logger;
}

let cached: AccountDeps | null = null;

export function getAccountDeps(): AccountDeps {
  if (cached) return cached;
  cached = {
    store: prismaAccountStore,
    limiter: prismaRateLimiter,
    // Resolved per send so a missing key only fails the send, not the route.
    email: { send: (msg, opts) => getEmailProvider().send(msg, opts) },
    google: new GoogleAuthLibraryVerifier(),
    hasher: { hash: hashPassword, compare: comparePassword, dummyHash: dummyPasswordHash },
    get secret() {
      return getVerificationSecret();
    },
    get appUrl() {
      return getAppUrl();
    },
    get apiUrl() {
      return getApiPublicUrl();
    },
    get onboardingEmails() {
      return onboardingEmailsEnabled();
    },
    postalAddress: process.env.EMAIL_POSTAL_ADDRESS?.trim() || undefined,
    now: () => new Date(),
    log,
  };
  return cached;
}
