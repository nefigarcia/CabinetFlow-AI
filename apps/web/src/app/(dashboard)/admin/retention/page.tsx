"use client";

import { useEffect, useState } from "react";
import type { RetentionMetrics, Rate } from "@woodcraft/shared";
import { apiClient } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { errorMessage } from "@/components/auth/AuthUi";

// Internal-only registration / retention / email report. Not linked from
// navigation. Every request is authorized server-side with the platform
// admin predicate; this client check only avoids a pointless request.

interface Report {
  window: { from: string; to: string; days: number };
  registrations: { started: number; verified: number; pendingVerification: number; google: number; emailPassword: number };
  emails: {
    welcomeSent: number;
    remindersSent: number;
    remindersSkippedActivated: number;
    delivered: number;
    bounced: number;
    complained: number;
    failed: number;
    byTemplate: { template: string; status: string; count: number }[];
  };
  cohort: RetentionMetrics;
  notes: string[];
}

const WINDOWS = [7, 30, 90, 180];

function pct(r: Rate): string {
  return r.rate === null ? "—" : `${(r.rate * 100).toFixed(1)}%`;
}

export default function AdminRetentionPage() {
  const isAdmin = useAuthStore((s) => s.user?.isPlatformAdmin === true);
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isAdmin) return;
    setError(null);
    apiClient
      .get<Report>(`/admin/retention?days=${days}`)
      .then(setReport)
      .catch((err) => setError(errorMessage(err, "Failed to load report")));
  }, [days, isAdmin]);

  if (!isAdmin) {
    return <div className="p-8 text-gray-400 text-sm">This page is only available to platform administrators.</div>;
  }

  return (
    <div className="p-6 md:p-8 max-w-5xl">
      <div className="flex flex-wrap items-end gap-4 mb-6">
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-white mb-1">Retention &amp; email</h1>
          <p className="text-gray-400 text-sm">Internal report · verified sign-ups only · all organizations</p>
        </div>
        <label className="text-sm text-gray-400">
          Window{" "}
          <select
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="ml-1 bg-surface-100 border border-surface-300 rounded px-2 py-1 text-white"
          >
            {WINDOWS.map((d) => (
              <option key={d} value={d}>Last {d} days</option>
            ))}
          </select>
        </label>
      </div>

      {error && <p role="alert" className="text-red-400 text-sm mb-4">{error}</p>}
      {!report ? (
        !error && <p className="text-gray-500 text-sm">Loading…</p>
      ) : (
        <div className="space-y-8">
          <Section title="Registrations">
            <Stat label="Sign-ups started" value={report.registrations.started} />
            <Stat label="Verified registrations" value={report.registrations.verified} />
            <Stat label="Pending verification" value={report.registrations.pendingVerification} />
            <Stat label="Google" value={report.registrations.google} />
            <Stat label="Email / password" value={report.registrations.emailPassword} />
          </Section>

          <Section title="Activation (cohort)">
            <Stat label="First projects" value={report.cohort.firstProjects} />
            <Stat label="First cabinets" value={report.cohort.firstCabinets} />
            <Stat label="Activation rate" value={pct(report.cohort.activation)} sub={`${report.cohort.activation.numerator} / ${report.cohort.activation.denominator}`} />
            <Stat label="Returned day 1" value={pct(report.cohort.day1Return)} sub={`${report.cohort.day1Return.numerator} / ${report.cohort.day1Return.denominator} eligible`} />
            <Stat label="Returned week 1" value={pct(report.cohort.week1Return)} sub={`${report.cohort.week1Return.numerator} / ${report.cohort.week1Return.denominator} eligible`} />
            <Stat label="Activated after reminder" value={report.cohort.activatedAfterReminder} sub={`of ${report.cohort.remindersSent} reminded`} />
          </Section>

          <Section title="Email">
            <Stat label="Welcome sent" value={report.emails.welcomeSent} />
            <Stat label="Reminders sent" value={report.emails.remindersSent} />
            <Stat label="Reminders skipped (activated)" value={report.emails.remindersSkippedActivated} />
            <Stat label="Delivered" value={report.emails.delivered} />
            <Stat label="Bounced" value={report.emails.bounced} />
            <Stat label="Complaints" value={report.emails.complained} />
            <Stat label="Failed" value={report.emails.failed} />
          </Section>

          <div>
            <h2 className="text-xs uppercase tracking-widest text-gray-500 mb-2">Jobs by template</h2>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-gray-500">
                  <th className="py-1 font-normal">Template</th>
                  <th className="py-1 font-normal">Status</th>
                  <th className="py-1 font-normal text-right">Count</th>
                </tr>
              </thead>
              <tbody>
                {report.emails.byTemplate.map((r) => (
                  <tr key={`${r.template}:${r.status}`} className="border-t border-surface-200 text-gray-300">
                    <td className="py-1.5">{r.template}</td>
                    <td className="py-1.5">{r.status}</td>
                    <td className="py-1.5 text-right tabular-nums">{r.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul className="text-xs text-gray-500 space-y-1 list-disc pl-4">
            {report.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h2 className="text-xs uppercase tracking-widest text-gray-500 mb-2">{title}</h2>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">{children}</div>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: number | string; sub?: string }) {
  return (
    <div className="bg-surface-50 border border-surface-200 rounded-xl p-4">
      <p className="text-gray-400 text-xs mb-1">{label}</p>
      <p className="text-white text-xl font-semibold tabular-nums">{value}</p>
      {sub && <p className="text-gray-500 text-[11px] mt-0.5">{sub}</p>}
    </div>
  );
}
