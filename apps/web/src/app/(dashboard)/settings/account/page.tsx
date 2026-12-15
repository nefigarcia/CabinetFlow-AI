"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { apiClient } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { GoogleSignInButton, googleSignInEnabled } from "@/components/auth/GoogleSignInButton";
import { errorMessage } from "@/components/auth/AuthUi";

// Sign-in & security. Connecting Google here is the ONLY way an existing
// account gets a Google identity: the user is already authenticated, and
// the fresh Google credential is verified on the server.

interface Me {
  email: string;
  emailVerified: boolean;
  hasPassword: boolean;
  googleLinked: boolean;
}

export default function AccountSettingsPage() {
  const updateUser = useAuthStore((s) => s.updateUser);
  const [me, setMe] = useState<Me | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [linked, setLinked] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await apiClient.get<{ user: Me }>("/auth/me");
      setMe(res.user);
      updateUser({ emailVerified: res.user.emailVerified });
    } catch (err) {
      setLoadError(errorMessage(err, "Couldn't load your account."));
    }
  }, [updateUser]);

  useEffect(() => {
    void load();
  }, [load]);

  async function link(credential: string, nonceToken: string) {
    setLinkError(null);
    try {
      await apiClient.post("/auth/google/link", { credential, nonceToken });
      setLinked(true);
      await load();
    } catch (err) {
      setLinkError(errorMessage(err, "Couldn't connect Google."));
    }
  }

  return (
    <div className="p-8 max-w-2xl">
      <Link href="/settings" className="text-xs text-gray-500 hover:text-gray-300">← Settings</Link>
      <h1 className="text-2xl font-bold text-white mt-2 mb-1">Sign-in &amp; security</h1>
      <p className="text-gray-400 text-sm mb-8">How you sign in to CabinetFlow.</p>

      {loadError && <p role="alert" className="text-red-400 text-sm">{loadError}</p>}
      {me && (
        <div className="space-y-3">
          <Row title="Email" detail={me.email}>
            <span className={me.emailVerified ? "text-green-400 text-xs" : "text-yellow-300 text-xs"}>
              {me.emailVerified ? "Verified" : "Not verified — use the banner above to verify"}
            </span>
          </Row>

          <Row title="Password" detail={me.hasPassword ? "Password sign-in is enabled." : "No password — you sign in with Google."}>
            <Link href="/forgot-password" className="text-xs text-brand-400 hover:underline">
              {me.hasPassword ? "Reset password" : "Set a password"}
            </Link>
          </Row>

          <Row
            title="Google"
            detail={me.googleLinked ? "Connected — you can use Continue with Google." : "Connect a Google account to sign in with one click."}
          >
            {me.googleLinked ? (
              <span className="text-green-400 text-xs">{linked ? "Connected just now" : "Connected"}</span>
            ) : googleSignInEnabled ? (
              <div className="w-full sm:w-64">
                <GoogleSignInButton context="use" onCredential={link} />
              </div>
            ) : (
              <span className="text-gray-500 text-xs">Not available</span>
            )}
          </Row>
          {linkError && <p role="alert" className="text-red-400 text-sm">{linkError}</p>}
        </div>
      )}
    </div>
  );
}

function Row({ title, detail, children }: { title: string; detail: string; children: React.ReactNode }) {
  return (
    <div className="bg-surface-50 border border-surface-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center gap-3">
      <div className="flex-1 min-w-0">
        <p className="text-white font-medium mb-0.5">{title}</p>
        <p className="text-gray-400 text-sm break-words">{detail}</p>
      </div>
      <div className="flex-shrink-0">{children}</div>
    </div>
  );
}
