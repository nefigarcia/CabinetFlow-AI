export type UserRole = "owner" | "admin" | "designer" | "viewer";

export interface TokenPayload {
  userId: string;
  orgId: string;
  role: UserRole;
  email: string;
  /** Session version at issue time. Tokens minted before migration 0006
   *  carry no claim and are treated as version 0. */
  sv?: number;
  iat?: number;
  exp?: number;
}

export interface AuthUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  role: UserRole;
  orgId: string;
  /** True when the user is on the platform-admin allow-list. Server-
   *  derived (via `isPlatformAdmin(ctx)`). The client uses this only to
   *  decide whether to SURFACE admin controls; every SYSTEM-scoped
   *  write is independently re-checked server-side, so a forged value
   *  here cannot escalate privileges. Optional for backwards
   *  compatibility with older auth payloads. */
  isPlatformAdmin?: boolean;
  /** Mailbox ownership proven (code, Google authority, or reset link).
   *  Optional for backwards compatibility with older auth payloads. */
  emailVerified?: boolean;
}

export interface AuthOrg {
  id: string;
  name: string;
  slug: string;
  plan: string;
}

export interface AuthResponse {
  user: AuthUser;
  org: AuthOrg;
  accessToken: string;
  refreshToken: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface RegisterRequest {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  orgName: string;
}

export interface RefreshRequest {
  refreshToken: string;
}

export interface RefreshResponse {
  accessToken: string;
  refreshToken: string;
}

// ─── Verified registration / Google sign-in ─────────────────────────────

/** POST /auth/register and /auth/resend-verification. Identical shape
 *  whether or not the address already has an account (anti-enumeration). */
export interface RegistrationStartedResponse {
  registrationToken: string;
  emailMasked: string;
  /** ISO timestamp — earliest moment a new code may be requested. */
  resendAvailableAt: string;
  /** ISO timestamp — current code expiry. */
  codeExpiresAt: string;
}

/** Successful verification / Google completion. `isNewAccount` is true
 *  only on the single request that created the account. */
export interface CompletedRegistrationResponse extends AuthResponse {
  isNewAccount: boolean;
}

export type GoogleAuthResponse =
  | ({ status: "signed_in" } & AuthResponse & { isNewAccount: false })
  | {
      status: "needs_profile";
      registrationToken: string;
      emailMasked: string;
      firstName: string;
      lastName: string;
      /** True when Google is not authoritative for the mailbox and a code
       *  was emailed that must accompany the completion request. */
      requiresEmailCode: boolean;
      resendAvailableAt: string | null;
    }
  | { status: "link_required"; emailMasked: string };
