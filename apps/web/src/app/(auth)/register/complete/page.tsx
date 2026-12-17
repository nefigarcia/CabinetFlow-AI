"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { googleCompleteRequestSchema, type CompletedRegistrationResponse } from "@woodcraft/shared";
import { apiClient } from "@/lib/api";
import { clearSignupFlow, readSignupFlow, type GoogleSignupFlow } from "@/lib/auth-flow";
import { trackCompleteRegistration } from "@/lib/analytics";
import { useAuthStore } from "@/store/auth";
import { AuthShell, FormError, authButtonCls, authInputCls, errorCode, errorMessage } from "@/components/auth/AuthUi";

// Google sign-up, final step: confirm name (prefilled from the VERIFIED
// Google token on the server) and add the workshop name. Google has already
// verified the email address, so no code is needed. The organization +
// owner are created once, then Quick Start begins.

export default function CompleteGoogleSignupPage() {
  const router = useRouter();
  const setAuth = useAuthStore((s) => s.setAuth);
  const [flow, setFlow] = useState<GoogleSignupFlow | null | undefined>(undefined);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [orgName, setOrgName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [errCode, setErrCode] = useState<string | undefined>();
  const [submitting, setSubmitting] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    const f = readSignupFlow("google");
    setFlow(f);
    if (f) {
      setFirstName(f.firstName);
      setLastName(f.lastName);
    }
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!flow || inFlight.current) return;
    const payload = { registrationToken: flow.registrationToken, firstName, lastName, orgName };
    const check = googleCompleteRequestSchema.safeParse(payload);
    if (!check.success) {
      setError(check.error.errors[0]?.message ?? "Please check the form.");
      return;
    }
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiClient.post<CompletedRegistrationResponse>("/auth/google/complete", payload);
      clearSignupFlow();
      setAuth(res.user, res.org, res.accessToken, res.refreshToken);
      trackCompleteRegistration(res);
      router.replace("/onboarding");
    } catch (err) {
      setErrCode(errorCode(err));
      setError(errorMessage(err, "We couldn't finish creating your account. Please try again."));
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  if (flow === undefined) return null;
  if (flow === null || errCode === "REGISTRATION_EXPIRED" || errCode === "REGISTRATION_NOT_FOUND") {
    return (
      <AuthShell>
        <h1 className="text-2xl font-bold text-white mb-2">Let&apos;s start again</h1>
        <p className="text-gray-400 text-sm mb-6">This sign-up session has expired. Continue with Google again to pick up where you left off.</p>
        <Link href="/register" className={`${authButtonCls} block text-center`}>Back to sign up</Link>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <h1 className="text-2xl font-bold text-white mb-2">Set up your workspace</h1>
      <p className="text-gray-400 text-sm mb-6">
        Signing up as <span className="text-white font-medium">{flow.emailMasked}</span>. One more step and you&apos;re in.
      </p>

      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <div className="flex gap-3">
          <div className="flex-1">
            <label htmlFor="g-first" className="block text-sm text-gray-300 mb-1">First name</label>
            <input id="g-first" autoComplete="given-name" value={firstName} onChange={(e) => setFirstName(e.target.value)} className={authInputCls} />
          </div>
          <div className="flex-1">
            <label htmlFor="g-last" className="block text-sm text-gray-300 mb-1">Last name</label>
            <input id="g-last" autoComplete="family-name" value={lastName} onChange={(e) => setLastName(e.target.value)} className={authInputCls} />
          </div>
        </div>
        <div>
          <label htmlFor="g-org" className="block text-sm text-gray-300 mb-1">Company or workshop name</label>
          <input id="g-org" autoComplete="organization" autoFocus value={orgName} onChange={(e) => setOrgName(e.target.value)} className={authInputCls} />
        </div>

        <div aria-live="polite">
          <FormError message={error} />
        </div>

        {errCode === "ACCOUNT_EXISTS" || errCode === "REGISTRATION_COMPLETED" ? (
          <Link href="/login" className={`${authButtonCls} block text-center`}>Go to sign in</Link>
        ) : (
          <button type="submit" disabled={submitting} className={authButtonCls}>
            {submitting ? "Creating your workspace…" : "Create my workspace"}
          </button>
        )}
      </form>
    </AuthShell>
  );
}
