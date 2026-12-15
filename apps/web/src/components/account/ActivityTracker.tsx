"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { EMAIL_CTA_SOURCES, type EmailCtaSource } from "@woodcraft/shared";
import { reportActivity } from "@/lib/activity";
import { useAuthStore } from "@/store/auth";

// Mounted once in the dashboard layout. Reports authenticated product
// activity on load and when the tab regains focus (throttled), attributes
// onboarding-email CTA clicks (`?src=welcome|onboarding_reminder`, then
// strips the param), and refreshes the server-confirmed emailVerified flag.
// A session revoked by a password reset fails here and is signed out by
// the API client's refresh handling.

function isEmailSource(v: string | null): v is EmailCtaSource {
  return v !== null && (EMAIL_CTA_SOURCES as readonly string[]).includes(v);
}

export function ActivityTracker() {
  const router = useRouter();
  const pathname = usePathname();
  const updateUser = useAuthStore((s) => s.updateUser);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const src = params.get("src");
    if (isEmailSource(src)) {
      void reportActivity("email_cta_clicked", src);
      params.delete("src");
      const qs = params.toString();
      router.replace(`${pathname}${qs ? `?${qs}` : ""}`, { scroll: false });
    }
  }, [pathname, router]);

  useEffect(() => {
    const ping = async () => {
      const res = await reportActivity("app_open");
      if (res) updateUser({ emailVerified: res.emailVerified });
    };
    void ping();
    const onVisible = () => {
      if (document.visibilityState === "visible") void ping();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [updateUser]);

  return null;
}
