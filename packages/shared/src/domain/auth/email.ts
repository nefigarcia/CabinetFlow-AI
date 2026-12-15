// Email address helpers shared by the API (authoritative) and the web app
// (display only). Pure — no I/O, safe for browser bundles.

/** Canonical form used for every lookup, uniqueness check and rate-limit
 *  key: trimmed + lowercased. Deliberately does NOT strip dots or `+tag`
 *  aliases — those are distinct mailboxes on most providers, and treating
 *  them as equal would let one person block another's address. */
export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

/** `jane.doe@example.com` → `ja•••@example.com`. Used in UI and API
 *  responses so a verification screen never needs the raw address. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) return "•••";
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}•••@${domain}`;
}

const GOOGLE_CONSUMER_DOMAINS = new Set(["gmail.com", "googlemail.com"]);

/** True when Google is authoritative for the mailbox behind a verified
 *  Google ID token: consumer Gmail addresses, or Google Workspace accounts
 *  (the ID token carries an `hd` hosted-domain claim matching the email's
 *  domain). For any other address — e.g. a Google account registered with
 *  a Yahoo or company address — `email_verified` only proves Google once
 *  checked it, so CabinetFlow requires its own mailbox code. */
export function isGoogleAuthoritativeEmail(email: string, hostedDomain?: string | null): boolean {
  const normalized = normalizeEmail(email);
  const domain = normalized.slice(normalized.lastIndexOf("@") + 1);
  if (GOOGLE_CONSUMER_DOMAINS.has(domain)) return true;
  if (hostedDomain && hostedDomain.trim().toLowerCase() === domain) return true;
  return false;
}
