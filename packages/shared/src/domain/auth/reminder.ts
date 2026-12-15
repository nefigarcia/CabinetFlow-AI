import type { OnboardingStatus } from "../onboarding/status";

// Send-time decision for the 24-hour onboarding reminder. Pure: the worker
// loads the CURRENT onboarding status (the same `loadOnboardingStatus` the
// /onboarding page uses) and the recipient's eligibility, then asks this
// function what — if anything — to send.

export type OnboardingEmailSkipReason =
  | "activated"
  | "unsubscribed"
  | "suppressed"
  | "unverified"
  | "disabled"
  | "user_missing";

export interface OnboardingEligibilityInput {
  enabled: boolean;
  userExists: boolean;
  emailVerified: boolean;
  optedOut: boolean;
  suppressed: boolean;
}

/** Eligibility shared by every nonessential onboarding email. Security
 *  emails (verification, reset, password changed) never consult this. */
export function onboardingEmailBlockReason(
  input: OnboardingEligibilityInput,
): OnboardingEmailSkipReason | null {
  if (!input.userExists) return "user_missing";
  if (!input.enabled) return "disabled";
  if (input.optedOut) return "unsubscribed";
  if (input.suppressed) return "suppressed";
  if (!input.emailVerified) return "unverified";
  return null;
}

export interface ReminderProject {
  id: string;
  name: string;
  clientName: string | null;
}

export type ReminderDecision =
  | { action: "skip"; reason: OnboardingEmailSkipReason }
  | { action: "send"; variant: "no_project" }
  | {
      action: "send";
      variant: "project";
      projectId: string;
      projectName: string;
      /** False when the name might reveal client details — the subject then
       *  falls back to generic wording (the body still names the project). */
      nameSafeForSubject: boolean;
    };

export function decideOnboardingReminder(
  status: OnboardingStatus,
  project: ReminderProject | null,
): ReminderDecision {
  // CASE C — activated (first cabinet persisted): never nag.
  if (status.activated) return { action: "skip", reason: "activated" };
  // CASE B — a project exists and is still readable at send time.
  if (status.steps.project && project) {
    return {
      action: "send",
      variant: "project",
      projectId: project.id,
      projectName: project.name,
      nameSafeForSubject: isSubjectSafeProjectName(project.name, project.clientName),
    };
  }
  // CASE A — no (accessible) project yet.
  return { action: "send", variant: "no_project" };
}

/** Conservative check before putting a user-entered project name in an
 *  email subject line (visible on lock screens and in inbox previews). */
export function isSubjectSafeProjectName(name: string, clientName: string | null): boolean {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > 40) return false;
  if (/[\r\n<>@]/.test(trimmed)) return false;
  if (/\d{5,}/.test(trimmed.replace(/[\s()-]/g, ""))) return false; // phone / street numbers
  if (clientName) {
    const client = clientName.trim().toLowerCase();
    if (client.length >= 3) {
      const lower = trimmed.toLowerCase();
      if (lower.includes(client)) return false;
      // Any distinctive word of the client name (e.g. a surname).
      const words = client.split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
      if (words.some((w) => lower.split(/[^a-z0-9]+/).includes(w))) return false;
    }
  }
  return true;
}
