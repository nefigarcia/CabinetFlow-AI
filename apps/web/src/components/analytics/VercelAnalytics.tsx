"use client";

import { Analytics } from "@vercel/analytics/next";
import { isSensitivePath } from "@/lib/auth-flow";

// Vercel Analytics with URL scrubbing: on pages that can carry a secret or
// flow state in the URL (reset / unsubscribe tokens), only the bare path is
// reported — never the query string or fragment.

export function VercelAnalytics() {
  return (
    <Analytics
      beforeSend={(event) => {
        try {
          const url = new URL(event.url);
          if (isSensitivePath(url.pathname)) return { ...event, url: `${url.origin}${url.pathname}` };
        } catch {
          // Unparseable URL — send as-is.
        }
        return event;
      }}
    />
  );
}
