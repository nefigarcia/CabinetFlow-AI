// Structured JSON logging for account + email flows. Callers pass only
// non-secret fields: ids, template names, status codes, masked emails.
// Codes, tokens, passwords, API keys and full addresses must never be
// passed in — `sanitizeError` additionally scrubs provider error text.

type Level = "info" | "warn" | "error";
type Fields = Record<string, string | number | boolean | null | undefined>;

export interface Logger {
  info(event: string, fields?: Fields): void;
  warn(event: string, fields?: Fields): void;
  error(event: string, fields?: Fields): void;
}

function emit(level: Level, event: string, fields: Fields = {}): void {
  const line = JSON.stringify({ level, event, ts: new Date().toISOString(), ...fields });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

export const log: Logger = {
  info: (e, f) => emit("info", e, f),
  warn: (e, f) => emit("warn", e, f),
  error: (e, f) => emit("error", e, f),
};

export const silentLogger: Logger = { info() {}, warn() {}, error() {} };

/** Reduce an unknown error to a short, secret-free string safe to persist
 *  (email_jobs.last_error) and log. Strips anything shaped like an email
 *  address, bearer/API key, or long token. */
export function sanitizeError(err: unknown, max = 300): string {
  const raw =
    err instanceof Error ? `${err.name}: ${err.message}` : typeof err === "string" ? err : "Unknown error";
  return raw
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    .replace(/\b(re_|sk_|whsec_|Bearer\s+)[A-Za-z0-9_\-.]+/g, "[secret]")
    .replace(/[A-Za-z0-9_\-]{32,}/g, "[token]")
    .slice(0, max);
}
