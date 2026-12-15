// Server-only configuration for account + email features. Read lazily
// (not at module load) so builds succeed without secrets and tests can set
// process.env first. NOTHING here is ever sent to the browser: the API app
// has no NEXT_PUBLIC_* consumers for these values.
//
// Env loading follows the existing strategy: apps/api/next.config.mjs
// copies the monorepo-root .env into process.env; Vercel project settings
// (or per-app .env.local) take precedence.

const isProduction = () => process.env.NODE_ENV === "production";

function trimmed(name: string): string | undefined {
  const v = process.env[name];
  if (v === undefined) return undefined;
  const t = v.trim();
  return t.length > 0 ? t : undefined;
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

/** Trusted public origin of the web app — the ONLY base used for links in
 *  emails (verification, reset, onboarding). Never derived from request
 *  headers. Required in production; dev falls back to CORS_ORIGIN. */
export function getAppUrl(): string {
  const explicit = trimmed("APP_URL");
  if (explicit) return stripTrailingSlash(explicit);
  if (isProduction()) throw new ConfigError("APP_URL must be set in production");
  return stripTrailingSlash(trimmed("CORS_ORIGIN") ?? "http://localhost:3000");
}

/** Public origin of THIS API (for RFC 8058 one-click unsubscribe). */
export function getApiPublicUrl(): string {
  const explicit = trimmed("API_PUBLIC_URL") ?? trimmed("NEXT_PUBLIC_API_URL");
  if (explicit) return stripTrailingSlash(explicit).replace(/\/api$/, "");
  if (isProduction()) throw new ConfigError("API_PUBLIC_URL must be set in production");
  return "http://localhost:3001";
}

/** `"CabinetFlow AI <hello@example.com>"`. EMAIL_FROM wins; otherwise the
 *  existing RESEND_FROM_EMAIL / RESEND_FROM_NAME pair is reused. */
export function getEmailFrom(): string {
  const explicit = trimmed("EMAIL_FROM");
  if (explicit) return explicit;
  const address = trimmed("RESEND_FROM_EMAIL");
  if (!address) throw new ConfigError("EMAIL_FROM (or RESEND_FROM_EMAIL) must be set");
  const name = trimmed("RESEND_FROM_NAME") ?? "CabinetFlow";
  return `${name.replace(/[<>"]/g, "")} <${address}>`;
}

/** Monitored inbox for founder replies. Falls back to the from-address. */
export function getEmailReplyTo(): string | undefined {
  return trimmed("EMAIL_REPLY_TO") ?? trimmed("RESEND_FROM_EMAIL");
}

export function getResendApiKey(): string | undefined {
  return trimmed("RESEND_API_KEY");
}

export function getResendWebhookSecret(): string | undefined {
  return trimmed("RESEND_WEBHOOK_SECRET");
}

export function getCronSecret(): string | undefined {
  return trimmed("CRON_SECRET");
}

export function getGoogleClientId(): string | undefined {
  return trimmed("GOOGLE_CLIENT_ID");
}

export function onboardingEmailsEnabled(): boolean {
  const v = (trimmed("ONBOARDING_EMAILS_ENABLED") ?? "").toLowerCase();
  return v === "true" || v === "1" || v === "yes";
}

let warnedSecretFallback = false;

/** Key for HMAC-ing verification codes, unsubscribe tokens and rate-limit
 *  identifiers. Required in production. In development it is derived from
 *  JWT_REFRESH_SECRET (with a one-time warning) so local setup still works. */
export function getVerificationSecret(): string {
  const explicit = trimmed("EMAIL_VERIFICATION_SECRET");
  if (explicit) {
    if (explicit.length < 32) throw new ConfigError("EMAIL_VERIFICATION_SECRET must be at least 32 characters");
    return explicit;
  }
  if (isProduction()) throw new ConfigError("EMAIL_VERIFICATION_SECRET must be set in production");
  const fallback = trimmed("JWT_REFRESH_SECRET");
  if (!fallback) throw new ConfigError("EMAIL_VERIFICATION_SECRET must be set");
  if (!warnedSecretFallback) {
    warnedSecretFallback = true;
    console.warn("[config] EMAIL_VERIFICATION_SECRET not set — using a dev-only derived key");
  }
  return `dev-derived:${fallback}`;
}

/** "resend" sends through Resend; "log" writes to a local dev outbox.
 *  Non-production defaults to "log" so a dev server pointed at a shared
 *  database can never email real customers by accident. */
export function getEmailDeliveryMode(): "resend" | "log" {
  const v = (trimmed("EMAIL_DELIVERY_MODE") ?? "").toLowerCase();
  if (isProduction()) return "resend";
  return v === "resend" ? "resend" : "log";
}

/** Recipients allowed when a non-production server uses Resend mode.
 *  Comma-separated addresses or `@domain` suffixes. */
export function getDevRecipientAllowlist(): string[] {
  return (trimmed("EMAIL_DEV_ALLOWED_RECIPIENTS") ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/** The batch email worker refuses to run outside production unless
 *  explicitly allowed (local DATABASE_URL may point at shared data). */
export function emailWorkerAllowed(): boolean {
  if (isProduction()) return true;
  return (trimmed("EMAIL_WORKER_ALLOW_NON_PRODUCTION") ?? "").toLowerCase() === "true";
}
