"use client";

import { useEffect, useState } from "react";

// Small shared pieces for the auth pages, matching the existing login /
// register look (surface backgrounds, brand accent, compact type).

export const authInputCls =
  "w-full bg-surface-100 border border-surface-300 rounded-lg px-3 py-2 text-white text-sm focus:outline-none focus:ring-2 focus:ring-brand-500";

export const authButtonCls =
  "w-full bg-brand-500 hover:bg-brand-600 disabled:opacity-50 text-white font-medium rounded-lg py-2 text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-400";

export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-surface p-4">
      <div className="w-full max-w-sm">{children}</div>
    </div>
  );
}

export function FormError({ message }: { message: string | null | undefined }) {
  if (!message) return null;
  return (
    <p role="alert" className="text-red-400 text-sm">
      {message}
    </p>
  );
}

export function FormNotice({ children }: { children: React.ReactNode }) {
  return (
    <div role="status" className="rounded-lg border border-surface-300 bg-surface-100 p-3 text-sm text-gray-300">
      {children}
    </div>
  );
}

/** Shown wherever a code is emailed: new sending domains often land in
 *  spam / junk (especially Outlook / Hotmail) until reputation builds. */
export function SpamHint({ compact = false }: { compact?: boolean }) {
  return (
    <div
      role="note"
      className={`rounded-lg border border-surface-300 bg-surface-100 text-gray-300 ${
        compact ? "p-2 text-xs mb-3" : "p-3 text-sm mb-6"
      }`}
    >
      <span className="font-medium text-white">Don&apos;t see the email?</span> Check your <strong>spam</strong> or{" "}
      <strong>junk</strong> folder, and mark it &ldquo;Not spam&rdquo; so future emails from CabinetFlow reach your inbox.
    </div>
  );
}

/** Seconds remaining until `iso` (0 when passed). Re-renders every second. */
export function useCountdown(iso: string | null | undefined): number {
  const target = iso ? Date.parse(iso) : 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!target || target <= Date.now()) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [target]);
  return target ? Math.max(0, Math.ceil((target - now) / 1000)) : 0;
}

/** Error code from ApiError (`code` field), if any. */
export function errorCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err
    ? ((err as { code?: string }).code ?? undefined)
    : undefined;
}

export function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}
