import { appendFile, mkdir, open, readFile, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

// Centralized AI budget manager (Part 20).
//
//   reserve()   — BEFORE a paid call: holds the worst-case cost (input
//                 estimate + max output) against daily/weekly/monthly and
//                 per-task limits. Refuses if any limit would be exceeded.
//   reconcile() — AFTER the call: replaces the hold with the actual cost.
//   release()   — call failed before any billing: drops the hold.
//
// The ledger is an append-only JSONL file guarded by an exclusive lock file,
// so concurrent agents (or two factory processes on one host) can never
// jointly exceed a shared budget. A hold that is never reconciled or
// released (crash, unknown billing) stays counted as spent — never under-count.

export interface BudgetLimits {
  dailyUsd: number;
  weeklyUsd: number;
  monthlyUsd: number;
  maxCostPerTaskUsd: number;
}

type Entry =
  | { type: "reserve"; id: string; taskId: string; agentId: string; usd: number; at: string }
  | { type: "reconcile"; id: string; usd: number; at: string; inputTokens: number; outputTokens: number; model: string }
  | { type: "release"; id: string; at: string };

export interface Reservation {
  id: string;
  usd: number;
}

export class BudgetExceeded extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetExceeded";
  }
}

const DAY = 86_400_000;
const LOCK_RETRY_MS = 25;
const LOCK_TIMEOUT_MS = 10_000;
const STALE_LOCK_MS = 30_000;

export class BudgetManager {
  constructor(
    private readonly ledgerPath: string,
    private readonly limits: BudgetLimits,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private async withLock<T>(fn: () => Promise<T>): Promise<T> {
    const lock = `${this.ledgerPath}.lock`;
    await mkdir(dirname(this.ledgerPath), { recursive: true });
    const started = Date.now();
    for (;;) {
      try {
        const h = await open(lock, "wx");
        await h.writeFile(String(process.pid));
        await h.close();
        break;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        const { stat } = await import("node:fs/promises");
        const s = await stat(lock).catch(() => null);
        if (s && Date.now() - s.mtimeMs > STALE_LOCK_MS) await rm(lock, { force: true });
        if (Date.now() - started > LOCK_TIMEOUT_MS) throw new BudgetExceeded("Budget ledger is locked — refusing paid execution");
        await new Promise((r) => setTimeout(r, LOCK_RETRY_MS));
      }
    }
    try {
      return await fn();
    } finally {
      await rm(lock, { force: true });
    }
  }

  private async entries(): Promise<Entry[]> {
    const text = await readFile(this.ledgerPath, "utf8").catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return "";
      throw e;
    });
    return text
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Entry);
  }

  /** USD committed or held since each window start. */
  async spent(): Promise<{ day: number; week: number; month: number }> {
    return this.computeSpent(await this.entries());
  }

  private computeSpent(entries: Entry[]): { day: number; week: number; month: number } {
    const now = this.now();
    const dayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
    const weekStart = dayStart - ((now.getUTCDay() + 6) % 7) * DAY; // Monday
    const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);

    const reserves = new Map<string, { usd: number; at: number }>();
    for (const e of entries) {
      if (e.type === "reserve") reserves.set(e.id, { usd: e.usd, at: Date.parse(e.at) });
      else if (e.type === "reconcile") {
        const r = reserves.get(e.id);
        if (r) r.usd = e.usd; // actual replaces the hold; keep original timestamp
      } else if (e.type === "release") reserves.delete(e.id);
    }
    const sum = (from: number) => [...reserves.values()].filter((r) => r.at >= from).reduce((s, r) => s + r.usd, 0);
    return { day: sum(dayStart), week: sum(weekStart), month: sum(monthStart) };
  }

  async reserve(taskId: string, agentId: string, worstCaseUsd: number): Promise<Reservation> {
    if (!Number.isFinite(worstCaseUsd) || worstCaseUsd < 0) {
      throw new BudgetExceeded("Cost estimate unavailable — refusing paid execution");
    }
    if (worstCaseUsd > this.limits.maxCostPerTaskUsd) {
      throw new BudgetExceeded(
        `Task worst case $${worstCaseUsd.toFixed(4)} exceeds per-task limit $${this.limits.maxCostPerTaskUsd}`,
      );
    }
    return this.withLock(async () => {
      const spent = this.computeSpent(await this.entries());
      const checks: [string, number, number][] = [
        ["daily", spent.day, this.limits.dailyUsd],
        ["weekly", spent.week, this.limits.weeklyUsd],
        ["monthly", spent.month, this.limits.monthlyUsd],
      ];
      for (const [name, used, limit] of checks) {
        if (used + worstCaseUsd > limit) {
          throw new BudgetExceeded(
            `${name} budget would be exceeded: $${used.toFixed(4)} used + $${worstCaseUsd.toFixed(4)} > $${limit}`,
          );
        }
      }
      const entry: Entry = { type: "reserve", id: randomUUID(), taskId, agentId, usd: worstCaseUsd, at: this.now().toISOString() };
      await appendFile(this.ledgerPath, JSON.stringify(entry) + "\n");
      return { id: entry.id, usd: worstCaseUsd };
    });
  }

  async reconcile(
    reservation: Reservation,
    actual: { usd: number; inputTokens: number; outputTokens: number; model: string },
  ): Promise<void> {
    await this.withLock(async () => {
      const entry: Entry = { type: "reconcile", id: reservation.id, at: this.now().toISOString(), ...actual };
      await appendFile(this.ledgerPath, JSON.stringify(entry) + "\n");
    });
  }

  async release(reservation: Reservation): Promise<void> {
    await this.withLock(async () => {
      const entry: Entry = { type: "release", id: reservation.id, at: this.now().toISOString() };
      await appendFile(this.ledgerPath, JSON.stringify(entry) + "\n");
    });
  }
}
