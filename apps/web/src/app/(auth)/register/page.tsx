"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  PASSWORD_MIN_LENGTH,
  registerRequestSchema,
  safeReturnTo,
  type RegisterRequest,
  type RegistrationStartedResponse,
} from "@woodcraft/shared";
import { apiClient } from "@/lib/api";
import { readSignupFlow, saveSignupFlow } from "@/lib/auth-flow";
import { AuthShell, FormError, FormNotice, authButtonCls, authInputCls, errorMessage } from "@/components/auth/AuthUi";
import { GoogleSignInButton, OrDivider, googleSignInEnabled } from "@/components/auth/GoogleSignInButton";
import { useGoogleAuth } from "@/components/auth/useGoogleAuth";

// Step 1 of verified registration. Submitting does NOT create an account
// or sign anyone in: the API stores a pending registration and emails a
// 6-digit code; /verify-email completes it. CompleteRegistration is fired
// there, only for a genuinely new account.

export default function RegisterPage() {
  return (
    <Suspense fallback={null}>
      <RegisterForm />
    </Suspense>
  );
}

function RegisterForm() {
  const router = useRouter();
  const params = useSearchParams();
  const returnTo = safeReturnTo(params.get("returnTo"), "/onboarding");
  const google = useGoogleAuth(returnTo);
  const [form, setForm] = useState<RegisterRequest>({
    email: "",
    password: "",
    firstName: "",
    lastName: "",
    orgName: "",
  });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  // "Change email" from the verification step comes back here prefilled.
  useEffect(() => {
    if (params.get("edit") !== "1") return;
    const flow = readSignupFlow("email");
    if (flow) setForm((f) => ({ ...f, ...flow.form }));
  }, [params]);

  function update(field: keyof RegisterRequest) {
    return (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [field]: e.target.value }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const check = registerRequestSchema.safeParse(form);
    if (!check.success) {
      setError(check.error.errors[0]?.message ?? "Please check the form.");
      return;
    }
    setLoading(true);
    try {
      const res = await apiClient.post<RegistrationStartedResponse>("/auth/register", form);
      saveSignupFlow({
        kind: "email",
        registrationToken: res.registrationToken,
        emailMasked: res.emailMasked,
        resendAvailableAt: res.resendAvailableAt,
        codeExpiresAt: res.codeExpiresAt,
        form: { firstName: form.firstName, lastName: form.lastName, orgName: form.orgName, email: form.email },
      });
      router.push("/verify-email");
    } catch (err: unknown) {
      setError(errorMessage(err, "Registration failed"));
      setLoading(false);
    }
  }

  return (
    <AuthShell>
      <h1 className="text-2xl font-bold text-white mb-2">Create account</h1>
      <p className="text-gray-400 text-sm mb-6">
        Already have one?{" "}
        <Link href="/login" className="text-brand-400 hover:underline">
          Sign in
        </Link>
      </p>

      {googleSignInEnabled && (
        <>
          <GoogleSignInButton context="signup" onCredential={google.onCredential} />
          {google.linkNotice && (
            <div className="mt-3">
              <FormNotice>{google.linkNotice}</FormNotice>
            </div>
          )}
          {google.error && <div className="mt-3"><FormError message={google.error} /></div>}
          <OrDivider />
        </>
      )}

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div className="flex gap-3">
          <div className="flex-1">
            <label htmlFor="reg-first" className="block text-sm text-gray-300 mb-1">First name</label>
            <input id="reg-first" autoComplete="given-name" required value={form.firstName} onChange={update("firstName")} className={authInputCls} />
          </div>
          <div className="flex-1">
            <label htmlFor="reg-last" className="block text-sm text-gray-300 mb-1">Last name</label>
            <input id="reg-last" autoComplete="family-name" required value={form.lastName} onChange={update("lastName")} className={authInputCls} />
          </div>
        </div>
        <div>
          <label htmlFor="reg-org" className="block text-sm text-gray-300 mb-1">Company name</label>
          <input id="reg-org" autoComplete="organization" required value={form.orgName} onChange={update("orgName")} className={authInputCls} />
        </div>
        <div>
          <label htmlFor="reg-email" className="block text-sm text-gray-300 mb-1">Email</label>
          <input id="reg-email" type="email" autoComplete="email" required value={form.email} onChange={update("email")} className={authInputCls} />
        </div>
        <div>
          <label htmlFor="reg-password" className="block text-sm text-gray-300 mb-1">
            Password <span className="text-gray-500">(min {PASSWORD_MIN_LENGTH} chars)</span>
          </label>
          <input
            id="reg-password"
            type="password"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            value={form.password}
            onChange={update("password")}
            className={authInputCls}
          />
        </div>

        <FormError message={error} />

        <button type="submit" disabled={loading || google.busy} className={authButtonCls}>
          {loading ? "Sending code…" : "Create account"}
        </button>
        <p className="text-xs text-gray-500 text-center">We&apos;ll email you a 6-digit code to confirm your address.</p>
      </form>
    </AuthShell>
  );
}
