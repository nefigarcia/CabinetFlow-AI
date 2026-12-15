"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import type { GoogleAuthResponse } from "@woodcraft/shared";
import { apiClient } from "@/lib/api";
import { saveSignupFlow } from "@/lib/auth-flow";
import { useAuthStore } from "@/store/auth";
import { errorMessage } from "./AuthUi";

// Shared Google credential handling for /login and /register.
//   signed_in     → existing account: sign in, go to returnTo (no Meta event)
//   needs_profile → new account: short completion step (/register/complete)
//   link_required → an account already uses this email; never auto-linked

export function useGoogleAuth(returnTo: string) {
  const router = useRouter();
  const setAuth = useAuthStore((s) => s.setAuth);
  const [error, setError] = useState<string | null>(null);
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onCredential = useCallback(
    async (credential: string, nonceToken: string) => {
      setError(null);
      setLinkNotice(null);
      setBusy(true);
      try {
        const res = await apiClient.post<GoogleAuthResponse>("/auth/google", { credential, nonceToken });
        if (res.status === "signed_in") {
          setAuth(res.user, res.org, res.accessToken, res.refreshToken);
          router.push(returnTo);
          return;
        }
        if (res.status === "needs_profile") {
          saveSignupFlow({
            kind: "google",
            registrationToken: res.registrationToken,
            emailMasked: res.emailMasked,
            firstName: res.firstName,
            lastName: res.lastName,
            requiresEmailCode: res.requiresEmailCode,
            resendAvailableAt: res.resendAvailableAt,
          });
          router.push("/register/complete");
          return;
        }
        setLinkNotice(
          `An account for ${res.emailMasked} already exists. Sign in with your email and password, then connect Google from Settings → Sign-in & security.`,
        );
      } catch (err) {
        setError(errorMessage(err, "Google sign-in failed. Please try again."));
      } finally {
        setBusy(false);
      }
    },
    [returnTo, router, setAuth],
  );

  return { onCredential, error, linkNotice, busy };
}
