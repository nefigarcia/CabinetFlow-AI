// Safe post-login destination handling. A `returnTo` value only ever
// comes back as a same-origin, app-internal PATH — never a URL — so a
// crafted link cannot bounce a freshly signed-in user to another site.

const AUTH_PAGES = [
  "/login",
  "/register",
  "/verify-email",
  "/forgot-password",
  "/reset-password",
  "/register/complete",
];

export function safeReturnTo(raw: string | null | undefined, fallback = "/dashboard"): string {
  if (typeof raw !== "string") return fallback;
  const value = raw.trim();
  if (value.length === 0 || value.length > 512) return fallback;
  // Must be a rooted path. Rejects absolute URLs, protocol-relative
  // `//evil.com`, backslash variants browsers normalise to `//`, and
  // anything with control characters or whitespace.
  if (!value.startsWith("/")) return fallback;
  if (value.startsWith("//") || value.startsWith("/\\")) return fallback;
  if (/[\\\s\u0000-\u001f\u007f]/.test(value)) return fallback;
  if (/^\/+[a-z][a-z0-9+.-]*:/i.test(value)) return fallback;

  const pathOnly = value.split(/[?#]/)[0] ?? "";
  if (AUTH_PAGES.some((p) => pathOnly === p || pathOnly.startsWith(`${p}/`))) return fallback;
  return value;
}
