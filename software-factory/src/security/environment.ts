import type { FactoryConfig } from "../config/env.js";

// Environment isolation checks run before any agent work. The factory must
// never operate against production data, so these fail closed.

export class EnvironmentViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvironmentViolation";
  }
}

/** Variables that identify the customer-facing production stack. Their
 *  presence in the factory's environment means it was started with the
 *  application's .env — refuse rather than risk using them. */
const PRODUCT_SECRETS = [
  "DATABASE_URL",
  "JWT_ACCESS_SECRET",
  "JWT_REFRESH_SECRET",
  "RESEND_API_KEY",
  "AWS_SECRET_ACCESS_KEY",
  "EMAIL_VERIFICATION_SECRET",
  "CRON_SECRET",
];

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function assertIsolatedEnvironment(config: FactoryConfig, env: NodeJS.ProcessEnv = process.env): void {
  const leaked = PRODUCT_SECRETS.filter((k) => (env[k] ?? "").trim() !== "");
  if (leaked.length > 0) {
    throw new EnvironmentViolation(
      `Refusing to run: application credentials are present in the factory environment (${leaked.join(", ")}). ` +
        "Start the factory with software-factory/.env only — never the application's .env.",
    );
  }

  if (config.testDatabaseUrl) {
    const host = hostOf(config.testDatabaseUrl);
    if (!host) throw new EnvironmentViolation("SF_TEST_DATABASE_URL is not a valid URL");
    if (config.productionHosts.some((p) => host === p || host.endsWith(`.${p}`))) {
      throw new EnvironmentViolation(`SF_TEST_DATABASE_URL points at a production host (${host})`);
    }
  }

  for (const origin of config.allowedOrigins) {
    const host = hostOf(origin);
    if (!host) throw new EnvironmentViolation(`SF_ALLOWED_ORIGINS contains an invalid origin: ${origin}`);
    if (!config.productionWrites && config.productionHosts.includes(host)) {
      throw new EnvironmentViolation(
        `SF_ALLOWED_ORIGINS includes production (${host}). Browser agents may only target local or preview environments.`,
      );
    }
  }
}

/** Origin allow-list check used by browser tools before every navigation. */
export function isAllowedOrigin(config: FactoryConfig, url: string): boolean {
  try {
    const origin = new URL(url).origin.toLowerCase();
    return config.allowedOrigins.includes(origin);
  } catch {
    return false;
  }
}
