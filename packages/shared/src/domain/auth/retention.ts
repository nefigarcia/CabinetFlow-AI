// Cohort retention + activation metrics for the internal admin report.
// Pure — the API loads one row per newly registered user and this module
// does the arithmetic, so denominators and observation windows are tested.
//
// Definitions (all calendar days are UTC):
//   · Day-1 return  — any authenticated activity on registration day + 1.
//                     Eligible once that day has fully elapsed.
//   · Week-1 return — any activity on days +7 … +13 after registration.
//                     Eligible once day +13 has fully elapsed.
//   Users whose window has not closed yet are excluded from BOTH the
//   numerator and denominator (never counted as "not retained").
//   · Activation    — the user's organization persisted its first cabinet.
//   · "Activated after reminder" counts activations that happened after a
//     reminder was sent. It is an observation, not evidence the reminder
//     caused the activation (there is no control group).

export interface RetentionCohortRow {
  registeredAt: Date;
  signupMethod: "email" | "google" | null;
  /** Distinct UTC days (YYYY-MM-DD) with authenticated product activity. */
  activeDays: string[];
  firstProjectAt: Date | null;
  activatedAt: Date | null;
  reminderSentAt: Date | null;
}

export interface Rate {
  numerator: number;
  denominator: number;
  /** null when the denominator is 0. */
  rate: number | null;
}

export interface RetentionMetrics {
  cohortSize: number;
  bySignupMethod: { email: number; google: number; legacyOrUnknown: number };
  firstProjects: number;
  firstCabinets: number;
  activation: Rate;
  day1Return: Rate;
  week1Return: Rate;
  remindersSent: number;
  activatedAfterReminder: number;
}

const DAY_MS = 86_400_000;

export function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function startOfUtcDay(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function rate(numerator: number, denominator: number): Rate {
  return { numerator, denominator, rate: denominator === 0 ? null : numerator / denominator };
}

export function computeRetentionMetrics(rows: RetentionCohortRow[], now: Date): RetentionMetrics {
  let email = 0;
  let google = 0;
  let legacy = 0;
  let firstProjects = 0;
  let firstCabinets = 0;
  let d1Eligible = 0;
  let d1Returned = 0;
  let w1Eligible = 0;
  let w1Returned = 0;
  let remindersSent = 0;
  let activatedAfterReminder = 0;
  const nowMs = now.getTime();

  for (const row of rows) {
    if (row.signupMethod === "email") email++;
    else if (row.signupMethod === "google") google++;
    else legacy++;
    if (row.firstProjectAt) firstProjects++;
    if (row.activatedAt) firstCabinets++;

    const day0 = startOfUtcDay(row.registeredAt);
    const active = new Set(row.activeDays);

    // Day +1 is observable once day +2 has started.
    if (nowMs >= day0 + 2 * DAY_MS) {
      d1Eligible++;
      if (active.has(utcDay(new Date(day0 + DAY_MS)))) d1Returned++;
    }
    // Days +7 … +13 are observable once day +14 has started.
    if (nowMs >= day0 + 14 * DAY_MS) {
      w1Eligible++;
      let returned = false;
      for (let i = 7; i <= 13 && !returned; i++) {
        returned = active.has(utcDay(new Date(day0 + i * DAY_MS)));
      }
      if (returned) w1Returned++;
    }

    if (row.reminderSentAt) {
      remindersSent++;
      if (row.activatedAt && row.activatedAt.getTime() > row.reminderSentAt.getTime()) {
        activatedAfterReminder++;
      }
    }
  }

  return {
    cohortSize: rows.length,
    bySignupMethod: { email, google, legacyOrUnknown: legacy },
    firstProjects,
    firstCabinets,
    activation: rate(firstCabinets, rows.length),
    day1Return: rate(d1Returned, d1Eligible),
    week1Return: rate(w1Returned, w1Eligible),
    remindersSent,
    activatedAfterReminder,
  };
}
