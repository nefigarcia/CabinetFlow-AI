"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { safeReturnTo, type AuthResponse, type LoginRequest } from "@woodcraft/shared";
import { useAuthStore } from "@/store/auth";
import { apiClient } from "@/lib/api";
import { AuthShell, FormError, FormNotice, authButtonCls, authInputCls, errorMessage } from "@/components/auth/AuthUi";
import { GoogleSignInButton, OrDivider, googleSignInEnabled } from "@/components/auth/GoogleSignInButton";
import { useGoogleAuth } from "@/components/auth/useGoogleAuth";

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginForm />
    </Suspense>
  );
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  // Internal paths only (open-redirect safe); preserved from email links.
  const returnTo = safeReturnTo(params.get("returnTo"));
  const justReset = params.get("reset") === "1";
  const setAuth = useAuthStore((s) => s.setAuth);
  const [form, setForm] = useState<LoginRequest>({ email: "", password: "" });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const google = useGoogleAuth(returnTo);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await apiClient.post<AuthResponse>("/auth/login", form);
      setAuth(res.user, res.org, res.accessToken, res.refreshToken);
      router.push(returnTo);
    } catch (err: unknown) {
      setError(errorMessage(err, "Login failed"));
    } finally {
      setLoading(false);
    }
  }

  const registerHref = returnTo !== "/dashboard" ? `/register?returnTo=${encodeURIComponent(returnTo)}` : "/register";

  return (
    <AuthShell>
      <h1 className="text-2xl font-bold text-white mb-2">Sign in</h1>
      <p className="text-gray-400 text-sm mb-6">
        New here?{" "}
        <Link href={registerHref} className="text-brand-400 hover:underline">
          Create an account
        </Link>
      </p>

      {justReset && (
        <div className="mb-4">
          <FormNotice>Your password was updated. Sign in with your new password.</FormNotice>
        </div>
      )}

      {googleSignInEnabled && (
        <>
          <GoogleSignInButton context="signin" onCredential={google.onCredential} />
          {google.linkNotice && (
            <div className="mt-3">
              <FormNotice>{google.linkNotice}</FormNotice>
            </div>
          )}
          {google.error && <div className="mt-3"><FormError message={google.error} /></div>}
          <OrDivider />
        </>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="login-email" className="block text-sm text-gray-300 mb-1">Email</label>
          <input
            id="login-email"
            type="email"
            autoComplete="email"
            required
            value={form.email}
            onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
            className={authInputCls}
          />
        </div>
        <div>
          <div className="flex items-baseline justify-between mb-1">
            <label htmlFor="login-password" className="block text-sm text-gray-300">Password</label>
            <Link href="/forgot-password" className="text-xs text-brand-400 hover:underline">
              Forgot password?
            </Link>
          </div>
          <input
            id="login-password"
            type="password"
            autoComplete="current-password"
            required
            value={form.password}
            onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
            className={authInputCls}
          />
        </div>

        <FormError message={error} />

        <button type="submit" disabled={loading || google.busy} className={authButtonCls}>
          {loading ? "Signing in…" : "Sign in"}
        </button>
        {googleSignInEnabled && (
          <p className="text-xs text-gray-500 text-center">Signed up with Google? Use Continue with Google above.</p>
        )}
      </form>
    </AuthShell>
  );
}
