"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  googleCompleteRequestSchema,
  type CompletedRegistrationResponse,
  type RegistrationStartedResponse,
} from "@woodcraft/shared";
import { apiClient } from "@/lib/api";
import { clearSignupFlow, readSignupFlow, saveSignupFlow, type GoogleSignupFlow } from "@/lib/auth-flow";
import { trackCompleteRegistration } from "@/lib/analytics";
import { useAuthStore } from "@/store/auth";
import { CodeInput } from "@/components/auth/CodeInput";
import { AuthShell, FormError, authButtonCls, authInputCls, errorCode, errorMessage, useCountdown } from "@/components/auth/AuthUi";

// Google sign-up, final step: confirm name (prefilled from the VERIFIED
// Google token on the server) and add the workshop name. When Google
// isn't authoritative for the address, the emailed code is also required.
// The organization + owner are created once, then Quick Start begins.

export default function CompleteGoogleSignupPage() {
  const router = useRouter();
  const setAuth = useAuthStore((s) => s.setAuth);
  const [flow, setFlow] = useState<GoogleSignupFlow | null | undefined>(undefined);
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [orgName, setOrgName] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [errCode, setErrCode] = useState<string | undefined>();
  const [info, setInfo] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const inFlight = useRef(false);
  const resendIn = useCountdown(flow?.resendAvailableAt ?? null);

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
    const payload = {
      registrationToken: flow.registrationToken,
      firstName,
      lastName,
      orgName,
      ...(flow.requiresEmailCode ? { code } : {}),
    };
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
      if (flow.requiresEmailCode) setCode("");
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  async function resend() {
    if (!flow || resending || resendIn > 0) return;
    setResending(true);
    setError(null);
    try {
      const res = await apiClient.post<RegistrationStartedResponse>("/auth/resend-verification", {
        registrationToken: flow.registrationToken,
      });
      const next = { ...flow, resendAvailableAt: res.resendAvailableAt };
      saveSignupFlow(next);
      setFlow(next);
      setInfo(`We sent a new code to ${res.emailMasked}.`);
    } catch (err) {
      setError(errorMessage(err, "We couldn't send a new code."));
    } finally {
      setResending(false);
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

        {flow.requiresEmailCode && (
          <div>
            <p id="g-code-label" className="block text-sm text-gray-300 mb-1">Verification code</p>
            <p className="text-xs text-gray-500 mb-2">
              We emailed a 6-digit code to {flow.emailMasked} to confirm this address.
            </p>
            <CodeInput value={code} onChange={setCode} disabled={submitting} invalid={Boolean(error)} labelledBy="g-code-label" />
            <p className="text-xs text-gray-500 mt-2">
              {resendIn > 0 ? (
                `Resend available in ${resendIn}s`
              ) : (
                <button type="button" onClick={resend} disabled={resending} className="text-brand-400 hover:underline">
                  {resending ? "Sending…" : "Send a new code"}
                </button>
              )}
            </p>
          </div>
        )}

        <div aria-live="polite">
          <FormError message={error} />
          {info && <p className="text-sm text-gray-300">{info}</p>}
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
