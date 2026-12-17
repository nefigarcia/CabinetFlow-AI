"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { CompletedRegistrationResponse, RegistrationStartedResponse } from "@woodcraft/shared";
import { apiClient } from "@/lib/api";
import { clearSignupFlow, readSignupFlow, saveSignupFlow, type EmailSignupFlow } from "@/lib/auth-flow";
import { trackCompleteRegistration } from "@/lib/analytics";
import { useAuthStore } from "@/store/auth";
import { CodeInput } from "@/components/auth/CodeInput";
import { AuthShell, FormError, SpamHint, authButtonCls, errorCode, errorMessage, useCountdown } from "@/components/auth/AuthUi";

// Step 2 of verified registration. The flow token + masked address come
// from sessionStorage (never the URL). Success creates the account, signs
// the user in and fires CompleteRegistration exactly once.

const NEEDS_NEW_CODE = new Set(["CODE_EXPIRED", "TOO_MANY_ATTEMPTS", "CODE_ALREADY_USED"]);
const FLOW_OVER = new Set(["REGISTRATION_EXPIRED", "REGISTRATION_NOT_FOUND"]);
const ALREADY_DONE = new Set(["REGISTRATION_COMPLETED", "ACCOUNT_EXISTS"]);

export default function VerifyEmailPage() {
  const router = useRouter();
  const setAuth = useAuthStore((s) => s.setAuth);
  const [flow, setFlow] = useState<EmailSignupFlow | null | undefined>(undefined);
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errCode, setErrCode] = useState<string | undefined>();
  const [info, setInfo] = useState<string | null>(null);
  const inFlight = useRef(false);
  const resendIn = useCountdown(flow?.resendAvailableAt);

  useEffect(() => {
    setFlow(readSignupFlow("email"));
  }, []);

  const submit = useCallback(
    async (value: string) => {
      if (!flow || inFlight.current || value.length !== 6) return;
      inFlight.current = true;
      setSubmitting(true);
      setError(null);
      setInfo(null);
      try {
        const res = await apiClient.post<CompletedRegistrationResponse>("/auth/verify-email", {
          registrationToken: flow.registrationToken,
          code: value,
        });
        clearSignupFlow();
        setAuth(res.user, res.org, res.accessToken, res.refreshToken);
        trackCompleteRegistration(res);
        router.replace("/onboarding");
      } catch (err) {
        const c = errorCode(err);
        setErrCode(c);
        setError(errorMessage(err, "Verification failed. Please try again."));
        setCode("");
        inFlight.current = false;
        setSubmitting(false);
      }
    },
    [flow, router, setAuth],
  );

  async function resend() {
    if (!flow || resending || resendIn > 0) return;
    setResending(true);
    setError(null);
    setErrCode(undefined);
    try {
      const res = await apiClient.post<RegistrationStartedResponse>("/auth/resend-verification", {
        registrationToken: flow.registrationToken,
      });
      const next = { ...flow, resendAvailableAt: res.resendAvailableAt, codeExpiresAt: res.codeExpiresAt };
      saveSignupFlow(next);
      setFlow(next);
      setCode("");
      setInfo(`We sent a new code to ${res.emailMasked}. Earlier codes no longer work. Check your spam or junk folder if it doesn't arrive.`);
    } catch (err) {
      setErrCode(errorCode(err));
      setError(errorMessage(err, "We couldn't send a new code. Please try again."));
    } finally {
      setResending(false);
    }
  }

  if (flow === undefined) return null;

  if (flow === null || (errCode && FLOW_OVER.has(errCode))) {
    return (
      <AuthShell>
        <h1 className="text-2xl font-bold text-white mb-2">Let&apos;s start again</h1>
        <p className="text-gray-400 text-sm mb-6">
          Your sign-up session has expired or was opened in a different tab. Create your account again — it only takes a minute.
        </p>
        <Link href="/register" className={`${authButtonCls} block text-center`}>Back to sign up</Link>
      </AuthShell>
    );
  }

  const needsNewCode = errCode !== undefined && NEEDS_NEW_CODE.has(errCode);
  const alreadyDone = errCode !== undefined && ALREADY_DONE.has(errCode);

  return (
    <AuthShell>
      <h1 className="text-2xl font-bold text-white mb-2">Check your email</h1>
      <p className="text-gray-400 text-sm mb-6">
        We sent a 6-digit code to <span className="text-white font-medium">{flow.emailMasked}</span>. Enter it below to
        create your account. The code expires in 10 minutes.
      </p>
      <SpamHint />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit(code);
        }}
        className="space-y-4"
      >
        <p id="code-label" className="sr-only">Verification code</p>
        <CodeInput
          value={code}
          onChange={(v) => {
            setCode(v);
            if (error && !needsNewCode) setError(null);
          }}
          onComplete={(v) => void submit(v)}
          disabled={submitting || alreadyDone}
          invalid={Boolean(error)}
          labelledBy="code-label"
          autoFocus
        />

        <div aria-live="polite" className="space-y-2">
          <FormError message={error} />
          {info && <p className="text-sm text-gray-300">{info}</p>}
        </div>

        {alreadyDone ? (
          <Link href="/login" className={`${authButtonCls} block text-center`}>Go to sign in</Link>
        ) : needsNewCode ? (
          <button type="button" onClick={resend} disabled={resending || resendIn > 0} className={authButtonCls}>
            {resending ? "Sending…" : resendIn > 0 ? `Send a new code in ${resendIn}s` : "Send a new code"}
          </button>
        ) : (
          <button type="submit" disabled={submitting || code.length !== 6} className={authButtonCls}>
            {submitting ? "Verifying…" : "Verify email"}
          </button>
        )}
      </form>

      <div className="mt-6 flex flex-col gap-2 text-sm">
        {!needsNewCode && !alreadyDone && (
          <p className="text-gray-400">
            Still nothing after a minute?{" "}
            {resendIn > 0 ? (
              <span className="text-gray-500">resend in {resendIn}s</span>
            ) : (
              <button
                type="button"
                onClick={resend}
                disabled={resending}
                className="text-brand-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 rounded"
              >
                {resending ? "sending…" : "send a new code"}
              </button>
            )}
            .
          </p>
        )}
        <p className="text-gray-400">
          Wrong address?{" "}
          <Link href="/register?edit=1" className="text-brand-400 hover:underline">
            Change email
          </Link>
        </p>
      </div>
    </AuthShell>
  );
}
