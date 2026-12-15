"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { apiClient } from "@/lib/api";
import { AuthShell, FormError, FormNotice, authButtonCls, errorMessage } from "@/components/auth/AuthUi";

// Confirmation page for the footer link in onboarding emails. Visiting
// (GET) changes nothing — email security scanners prefetch links — the
// opt-out only happens when the person presses the button (POST). The
// token is removed from the address bar right away.

export default function UnsubscribePage() {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [state, setState] = useState<"idle" | "working" | "done">("idle");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("token");
    window.history.replaceState(null, "", window.location.pathname);
    setToken(t || null);
  }, []);

  async function confirm() {
    if (!token) return;
    setState("working");
    setError(null);
    try {
      await apiClient.post("/email/unsubscribe", { token });
      setState("done");
    } catch (err) {
      setError(errorMessage(err, "Something went wrong. Please try again."));
      setState("idle");
    }
  }

  if (token === undefined) return null;

  return (
    <AuthShell>
      <h1 className="text-2xl font-bold text-white mb-2">Onboarding emails</h1>
      {state === "done" ? (
        <FormNotice>
          You&apos;re unsubscribed from CabinetFlow onboarding emails. You&apos;ll still receive essential account and
          security emails (like password resets).
        </FormNotice>
      ) : token === null ? (
        <p className="text-gray-400 text-sm">This unsubscribe link is incomplete. Use the link from the most recent email.</p>
      ) : (
        <>
          <p className="text-gray-400 text-sm mb-6">
            Stop receiving onboarding tips and reminders from CabinetFlow? Account and security emails will still be sent.
          </p>
          <FormError message={error} />
          <button type="button" onClick={confirm} disabled={state === "working"} className={`${authButtonCls} mt-2`}>
            {state === "working" ? "Unsubscribing…" : "Unsubscribe"}
          </button>
        </>
      )}
      <p className="text-sm text-gray-400 mt-6">
        <Link href="/login" className="text-brand-400 hover:underline">Go to CabinetFlow</Link>
      </p>
    </AuthShell>
  );
}
