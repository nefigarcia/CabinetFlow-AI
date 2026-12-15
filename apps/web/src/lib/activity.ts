import type { ActivityEvent, EmailCtaSource } from "@woodcraft/shared";
import { apiClient } from "@/lib/api";

// Server-side product activity (POST /activity). This — not token refresh —
// is what marks a user as active. Fire-and-forget: failures never affect
// the UI. `app_open` is throttled per tab so focus changes don't spam it;
// milestone events are deduplicated on the server.

const APP_OPEN_THROTTLE_MS = 5 * 60_000;
let lastAppOpen = 0;

export async function reportActivity(
  event: ActivityEvent,
  source?: EmailCtaSource,
): Promise<{ emailVerified: boolean } | null> {
  if (event === "app_open") {
    const now = Date.now();
    if (now - lastAppOpen < APP_OPEN_THROTTLE_MS) return null;
    lastAppOpen = now;
  }
  try {
    return await apiClient.post<{ emailVerified: boolean }>("/activity", source ? { event, source } : { event });
  } catch {
    return null;
  }
}
