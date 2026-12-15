"use client";

import { useState } from "react";
import Link from "next/link";
import { forgotPasswordRequestSchema } from "@woodcraft/shared";
import { apiClient } from "@/lib/api";
import { AuthShell, FormError, FormNotice, authButtonCls, authInputCls, errorMessage } from "@/components/auth/AuthUi";

// Always shows the same confirmation, whether or not the address has an
// account (the API answers identically too).

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const check = forgotPasswordRequestSchema.safeParse({ email });
    if (!check.success) {
      setError(check.error.errors[0]?.message ?? "Enter a valid email address");
      return;
    }
    setLoading(true);
    try {
      await apiClient.post("/auth/forgot-password", { email });
      setDone(true);
    } catch (err) {
      setError(errorMessage(err, "Something went wrong. Please try again."));
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell>
      <h1 className="text-2xl font-bold text-white mb-2">Reset your password</h1>
      {done ? (
        <>
          <FormNotice>
            If an account exists for that email, we&apos;ve sent a link to reset your password. It expires in 30 minutes.
            Check your spam folder if it doesn&apos;t arrive in a few minutes.
          </FormNotice>
          <p className="text-sm text-gray-400 mt-6">
            <Link href="/login" className="text-brand-400 hover:underline">Back to sign in</Link>
          </p>
        </>
      ) : (
        <>
          <p className="text-gray-400 text-sm mb-6">Enter the email you use for CabinetFlow and we&apos;ll send you a reset link.</p>
          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div>
              <label htmlFor="fp-email" className="block text-sm text-gray-300 mb-1">Email</label>
              <input
                id="fp-email"
                type="email"
                autoComplete="email"
                required
                autoFocus
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className={authInputCls}
              />
            </div>
            <FormError message={error} />
            <button type="submit" disabled={loading} className={authButtonCls}>
              {loading ? "Sending…" : "Send reset link"}
            </button>
          </form>
          <p className="text-sm text-gray-400 mt-6">
            Remembered it? <Link href="/login" className="text-brand-400 hover:underline">Sign in</Link>
          </p>
        </>
      )}
    </AuthShell>
  );
}
