"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { PASSWORD_MIN_LENGTH, resetPasswordRequestSchema } from "@woodcraft/shared";
import { apiClient } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { AuthShell, FormError, FormNotice, authButtonCls, authInputCls, errorMessage } from "@/components/auth/AuthUi";

// The reset token arrives in the URL FRAGMENT (#token=…), which browsers
// never send to servers or in Referer headers. It is read once on mount
// and immediately removed from the address bar; the page sets
// referrer=no-referrer and Meta Pixel / analytics are suppressed here.
// Nothing is consumed by visiting this page — only the POST below.

export default function ResetPasswordPage() {
  const router = useRouter();
  const logout = useAuthStore((s) => s.logout);
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const hash = window.location.hash.startsWith("#") ? window.location.hash.slice(1) : "";
    const t = new URLSearchParams(hash).get("token");
    window.history.replaceState(null, "", window.location.pathname);
    setToken(t && t.length >= 40 ? t : null);
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!token) return;
    setError(null);
    const check = resetPasswordRequestSchema.safeParse({ token, password, confirmPassword });
    if (!check.success) {
      setError(check.error.errors[0]?.message ?? "Please check your password.");
      return;
    }
    setLoading(true);
    try {
      await apiClient.post("/auth/reset-password", { token, password, confirmPassword });
      // Every session (including any in this browser) was revoked.
      logout();
      setDone(true);
      setTimeout(() => router.replace("/login?reset=1"), 2500);
    } catch (err) {
      setError(errorMessage(err, "We couldn't update your password. Please try again."));
      setLoading(false);
    }
  }

  if (token === undefined) return null;

  return (
    <AuthShell>
      <h1 className="text-2xl font-bold text-white mb-2">Choose a new password</h1>
      {done ? (
        <FormNotice>
          Your password has been updated and you&apos;ve been signed out everywhere. Redirecting to sign in…{" "}
          <Link href="/login?reset=1" className="text-brand-400 hover:underline">Sign in now</Link>
        </FormNotice>
      ) : token === null ? (
        <>
          <p className="text-gray-400 text-sm mb-6">This reset link is invalid or incomplete. Request a new one — links expire after 30 minutes and work once.</p>
          <Link href="/forgot-password" className={`${authButtonCls} block text-center`}>Request a new link</Link>
        </>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4" noValidate>
          <p className="text-gray-400 text-sm">Signing out of all devices is part of the reset.</p>
          <div>
            <label htmlFor="rp-password" className="block text-sm text-gray-300 mb-1">
              New password <span className="text-gray-500">(min {PASSWORD_MIN_LENGTH} chars)</span>
            </label>
            <input id="rp-password" type="password" autoComplete="new-password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} className={authInputCls} />
          </div>
          <div>
            <label htmlFor="rp-confirm" className="block text-sm text-gray-300 mb-1">Confirm new password</label>
            <input id="rp-confirm" type="password" autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className={authInputCls} />
          </div>
          <FormError message={error} />
          {error?.includes("expired") && (
            <Link href="/forgot-password" className="text-sm text-brand-400 hover:underline">Request a new link</Link>
          )}
          <button type="submit" disabled={loading} className={authButtonCls}>
            {loading ? "Updating…" : "Update password"}
          </button>
        </form>
      )}
    </AuthShell>
  );
}
