"use client";

import { useState } from "react";
import { apiClient } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { CodeInput } from "@/components/auth/CodeInput";
import { errorMessage, useCountdown } from "@/components/auth/AuthUi";

// Staged verification for accounts created before verified sign-up (and
// team-invited members). Never blocks the product: a slim, dismissible bar
// with an inline 6-digit code step. Shown only when the server has
// confirmed `emailVerified === false`.

const GOLD = "#E8C547";
const DISMISS_KEY = "cabinetflow:verify-banner-dismissed";

export function EmailVerificationBanner() {
  const user = useAuthStore((s) => s.user);
  const updateUser = useAuthStore((s) => s.updateUser);
  const [dismissed, setDismissed] = useState(() => {
    try {
      return window.sessionStorage.getItem(DISMISS_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [step, setStep] = useState<"idle" | "code">("idle");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resendAt, setResendAt] = useState<string | null>(null);
  const resendIn = useCountdown(resendAt);

  if (!user || user.emailVerified !== false || dismissed) return null;

  async function sendCode() {
    setBusy(true);
    setError(null);
    try {
      const res = await apiClient.post<{ alreadyVerified: boolean; emailMasked: string; resendAvailableAt: string | null }>(
        "/auth/email-verification",
        {},
      );
      if (res.alreadyVerified) {
        updateUser({ emailVerified: true });
        return;
      }
      setResendAt(res.resendAvailableAt);
      setMsg(`We sent a 6-digit code to ${res.emailMasked} — check your spam or junk folder if you don't see it.`);
      setStep("code");
    } catch (err) {
      setError(errorMessage(err, "Couldn't send the code."));
    } finally {
      setBusy(false);
    }
  }

  async function confirm(value: string) {
    if (value.length !== 6 || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiClient.post("/auth/email-verification/confirm", { code: value });
      updateUser({ emailVerified: true });
    } catch (err) {
      setError(errorMessage(err, "That code didn't work."));
      setCode("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      role="region"
      aria-label="Verify your email"
      className="flex-shrink-0 px-3 sm:px-4 py-2 text-xs sm:text-sm flex flex-wrap items-center gap-x-3 gap-y-2"
      style={{ background: "#1A1810", borderBottom: "1px solid #3A3418", color: "#D8D2BE" }}
    >
      <span aria-hidden className="inline-block w-2 h-2 rounded-full" style={{ background: GOLD }} />
      {step === "idle" ? (
        <>
          <span className="flex-1 min-w-[200px]">Please verify your email address to keep your account secure and recoverable.</span>
          <button
            type="button"
            onClick={sendCode}
            disabled={busy}
            className="font-semibold rounded px-3 py-1 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E8C547]"
            style={{ background: GOLD, color: "#111214" }}
          >
            {busy ? "Sending…" : "Verify email"}
          </button>
        </>
      ) : (
        <>
          <span id="banner-code-label" className="flex-1 min-w-[200px]">{msg}</span>
          <div className="w-full sm:w-auto">
            <CodeInput value={code} onChange={setCode} onComplete={confirm} disabled={busy} invalid={Boolean(error)} labelledBy="banner-code-label" autoFocus />
          </div>
          <button
            type="button"
            onClick={sendCode}
            disabled={busy || resendIn > 0}
            className="underline underline-offset-2 disabled:opacity-50 disabled:no-underline"
          >
            {resendIn > 0 ? `Resend in ${resendIn}s` : "Resend"}
          </button>
        </>
      )}
      {error && <span role="alert" className="w-full text-red-400">{error}</span>}
      <button
        type="button"
        aria-label="Dismiss for now"
        onClick={() => {
          setDismissed(true);
          try {
            window.sessionStorage.setItem(DISMISS_KEY, "1");
          } catch {
            // ignore
          }
        }}
        className="ml-auto text-gray-500 hover:text-gray-300 px-1"
      >
        ✕
      </button>
    </div>
  );
}
