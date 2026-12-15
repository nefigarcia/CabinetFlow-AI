// Tab-scoped state for multi-step sign-up flows. Kept in sessionStorage —
// never in the URL — so emails and opaque flow tokens don't land in
// browser history, server logs, analytics or Referer headers. Cleared as
// soon as the flow completes.

export interface EmailSignupFlow {
  kind: "email";
  registrationToken: string;
  emailMasked: string;
  resendAvailableAt: string;
  codeExpiresAt: string;
  /** For "change email": prefill the form (never the password). */
  form: { firstName: string; lastName: string; orgName: string; email: string };
}

export interface GoogleSignupFlow {
  kind: "google";
  registrationToken: string;
  emailMasked: string;
  firstName: string;
  lastName: string;
  requiresEmailCode: boolean;
  resendAvailableAt: string | null;
  returnTo?: string;
}

const KEY = "cabinetflow:signup-flow";

export function saveSignupFlow(flow: EmailSignupFlow | GoogleSignupFlow): void {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(flow));
  } catch {
    // Storage blocked — the user will be asked to start again.
  }
}

export function readSignupFlow<K extends "email" | "google">(
  kind: K,
): (K extends "email" ? EmailSignupFlow : GoogleSignupFlow) | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as EmailSignupFlow | GoogleSignupFlow;
    return parsed.kind === kind ? (parsed as never) : null;
  } catch {
    return null;
  }
}

export function clearSignupFlow(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}

/** Paths whose URL may carry a secret or a flow — analytics never sees
 *  their query / fragment, and Meta Pixel is not fired on them. */
export const SENSITIVE_PATHS = ["/reset-password", "/verify-email", "/register/complete", "/unsubscribe", "/forgot-password"];

export function isSensitivePath(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return SENSITIVE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
