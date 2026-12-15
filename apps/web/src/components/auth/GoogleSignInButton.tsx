"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiClient } from "@/lib/api";

// "Continue with Google" via Google Identity Services — Google's own
// rendered button (official presentation; we never restyle it). The ID
// token goes to our API, which verifies it server-side; nothing from the
// browser is trusted. A per-attempt server nonce binds the token to this
// sign-in and blocks replay.
//
// Facebook / Instagram (and similar) in-app browsers block Google sign-in
// ("disallowed_useragent"), so there we hide the button and explain how to
// open the page in a real browser, keeping email sign-up available.

const CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
const GSI_SRC = "https://accounts.google.com/gsi/client";

interface GsiCredentialResponse {
  credential?: string;
}
interface GsiId {
  initialize(config: Record<string, unknown>): void;
  renderButton(el: HTMLElement, opts: Record<string, unknown>): void;
  cancel(): void;
}
declare global {
  interface Window {
    google?: { accounts?: { id?: GsiId } };
  }
}

let gsiPromise: Promise<void> | null = null;
function loadGsi(): Promise<void> {
  if (window.google?.accounts?.id) return Promise.resolve();
  gsiPromise ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = GSI_SRC;
    s.async = true;
    s.defer = true;
    s.onload = () => resolve();
    s.onerror = () => {
      gsiPromise = null;
      reject(new Error("Google script failed to load"));
    };
    document.head.appendChild(s);
  });
  return gsiPromise;
}

export function isEmbeddedBrowser(ua: string): boolean {
  return /FBAN|FBAV|FB_IAB|FBIOS|Instagram|Messenger|Line\/|LinkedInApp|Snapchat|TikTok|musical_ly|Twitter|; wv\)/i.test(ua);
}

type Props = {
  context: "signin" | "signup" | "use";
  onCredential: (credential: string, nonceToken: string) => Promise<void>;
};

export function GoogleSignInButton({ context, onCredential }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "embedded" | "unavailable">("loading");
  const [copied, setCopied] = useState(false);
  const nonceTokenRef = useRef<string | null>(null);
  const busyRef = useRef(false);
  const onCredentialRef = useRef(onCredential);
  onCredentialRef.current = onCredential;

  const setup = useCallback(async () => {
    const el = containerRef.current;
    if (!el || !CLIENT_ID) return;
    try {
      await loadGsi();
      const { nonce, nonceToken } = await apiClient.post<{ nonce: string; nonceToken: string }>("/auth/google/nonce", {});
      nonceTokenRef.current = nonceToken;
      const gsi = window.google?.accounts?.id;
      if (!gsi) throw new Error("GSI unavailable");
      gsi.initialize({
        client_id: CLIENT_ID,
        nonce,
        context,
        ux_mode: "popup",
        itp_support: true,
        callback: async (resp: GsiCredentialResponse) => {
          const token = nonceTokenRef.current;
          if (!resp.credential || !token || busyRef.current) return;
          busyRef.current = true;
          try {
            await onCredentialRef.current(resp.credential, token);
          } finally {
            busyRef.current = false;
            // Nonces are single-use — arm a fresh one for any retry.
            void setup();
          }
        },
      });
      el.innerHTML = "";
      gsi.renderButton(el, {
        type: "standard",
        theme: "filled_black",
        size: "large",
        text: context === "signup" ? "signup_with" : "continue_with",
        shape: "rectangular",
        logo_alignment: "left",
        width: Math.min(400, Math.max(200, Math.floor(el.getBoundingClientRect().width))),
      });
      setState("ready");
    } catch {
      setState("unavailable");
    }
  }, [context]);

  useEffect(() => {
    if (!CLIENT_ID) return;
    if (isEmbeddedBrowser(navigator.userAgent)) {
      setState("embedded");
      return;
    }
    void setup();
  }, [setup]);

  if (!CLIENT_ID) return null;

  if (state === "embedded") {
    return (
      <div role="note" className="rounded-lg border border-surface-300 bg-surface-100 p-3 text-sm text-gray-300">
        <p className="font-medium text-white mb-1">Google sign-in isn&apos;t available in this in-app browser</p>
        <p className="text-gray-400 text-xs leading-relaxed">
          Tap the <span aria-hidden>⋯</span> menu and choose <strong>Open in browser</strong> (or{" "}
          <strong>Open in Safari/Chrome</strong>) to continue with Google — or use your email below.
        </p>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(window.location.href.split("#")[0]!);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
          className="mt-2 text-xs text-brand-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 rounded"
        >
          {copied ? "Link copied — paste it in your browser" : "Copy link"}
        </button>
      </div>
    );
  }

  return (
    <div>
      <div ref={containerRef} className="w-full min-h-[44px] flex justify-center" aria-busy={state === "loading"} />
      {state === "unavailable" && (
        <p className="text-xs text-gray-500 text-center mt-1">
          Google sign-in is unavailable right now. You can use your email below.
        </p>
      )}
    </div>
  );
}

export function OrDivider() {
  return (
    <div className="flex items-center gap-3 my-5" role="separator" aria-label="or">
      <span className="h-px flex-1 bg-surface-300" />
      <span className="text-xs uppercase tracking-widest text-gray-500">or</span>
      <span className="h-px flex-1 bg-surface-300" />
    </div>
  );
}

export const googleSignInEnabled = Boolean(CLIENT_ID);
