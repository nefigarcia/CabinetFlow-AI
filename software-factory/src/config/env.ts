import { z } from "zod";

// Software Factory configuration. Read ONLY from the process environment the
// factory was started with (docker env_file / CI secrets / a local
// software-factory/.env loaded by the operator). It never loads the
// monorepo-root .env, which may hold production credentials (audit SF-016).
//
// Every switch that spends money, writes code or touches the outside world
// defaults to OFF. Unparseable values fail closed.

const bool = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v.trim() === "") return def;
      const s = v.trim().toLowerCase();
      if (["true", "1", "yes"].includes(s)) return true;
      if (["false", "0", "no"].includes(s)) return false;
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `not a boolean: ${v}` });
      return z.NEVER;
    });

const num = (def: number, min: number, max: number) =>
  z
    .string()
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v.trim() === "") return def;
      const n = Number(v);
      if (!Number.isFinite(n) || n < min || n > max) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `must be a number in [${min}, ${max}]` });
        return z.NEVER;
      }
      return n;
    });

const schema = z.object({
  SOFTWARE_FACTORY_ENABLED: bool(false),
  SF_LIVE_AI_ENABLED: bool(false),
  SF_AUTONOMOUS_REPAIRS_ENABLED: bool(false),
  SF_AUTO_MERGE_ENABLED: bool(false),
  SF_EXTERNAL_RESEARCH_ENABLED: bool(false),
  SF_PRODUCTION_WRITES_ENABLED: bool(false),
  SF_EMERGENCY_STOP: bool(false),

  SF_MAX_CONCURRENT_AGENTS: num(2, 1, 8),
  SF_MAX_REPAIR_ATTEMPTS: num(3, 1, 3),
  SF_MAX_ISSUES_PER_RUN: num(5, 1, 50),
  SF_MAX_TOKENS_PER_TASK: num(200_000, 1_000, 2_000_000),
  SF_MAX_COST_PER_TASK_USD: num(1, 0, 50),
  SF_MAX_TASK_DURATION_SEC: num(900, 10, 7_200),
  SF_MAX_BROWSER_ACTIONS: num(60, 1, 1_000),
  SF_MAX_RESEARCH_REQUESTS: num(20, 0, 500),

  SF_DAILY_BUDGET_USD: num(5, 0, 10_000),
  SF_WEEKLY_BUDGET_USD: num(25, 0, 50_000),
  SF_MONTHLY_BUDGET_USD: num(100, 0, 100_000),

  /** Where operational data (ledger, backlog, audit log) lives. Never the product DB. */
  SF_DATA_DIR: z.string().optional(),
  /** Origins the browser/QA agents may open. Comma-separated. */
  SF_ALLOWED_ORIGINS: z.string().optional(),
  /** Test database for browser journeys — validated by security/environment.ts. */
  SF_TEST_DATABASE_URL: z.string().optional(),
  /** Hostnames that identify production systems (never touched). */
  SF_PRODUCTION_HOSTS: z.string().optional(),
});

export type FactoryConfig = {
  enabled: boolean;
  liveAi: boolean;
  autonomousRepairs: boolean;
  autoMerge: boolean;
  externalResearch: boolean;
  productionWrites: boolean;
  emergencyStop: boolean;
  limits: {
    maxConcurrentAgents: number;
    maxRepairAttempts: number;
    maxIssuesPerRun: number;
    maxTokensPerTask: number;
    maxCostPerTaskUsd: number;
    maxTaskDurationSec: number;
    maxBrowserActions: number;
    maxResearchRequests: number;
  };
  budget: { dailyUsd: number; weeklyUsd: number; monthlyUsd: number };
  dataDir: string;
  allowedOrigins: string[];
  testDatabaseUrl: string | null;
  productionHosts: string[];
};

const DEFAULT_PRODUCTION_HOSTS = ["cabinetflowai.com", "www.cabinetflowai.com", "api.cabinetflowai.com"];

export function loadConfig(env: NodeJS.ProcessEnv = process.env): FactoryConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid Software Factory configuration — refusing to start (${issues})`);
  }
  const e = parsed.data;
  const list = (v?: string) =>
    (v ?? "")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
  return {
    enabled: e.SOFTWARE_FACTORY_ENABLED,
    liveAi: e.SF_LIVE_AI_ENABLED,
    autonomousRepairs: e.SF_AUTONOMOUS_REPAIRS_ENABLED,
    autoMerge: e.SF_AUTO_MERGE_ENABLED,
    externalResearch: e.SF_EXTERNAL_RESEARCH_ENABLED,
    productionWrites: e.SF_PRODUCTION_WRITES_ENABLED,
    emergencyStop: e.SF_EMERGENCY_STOP,
    limits: {
      maxConcurrentAgents: e.SF_MAX_CONCURRENT_AGENTS,
      maxRepairAttempts: e.SF_MAX_REPAIR_ATTEMPTS,
      maxIssuesPerRun: e.SF_MAX_ISSUES_PER_RUN,
      maxTokensPerTask: e.SF_MAX_TOKENS_PER_TASK,
      maxCostPerTaskUsd: e.SF_MAX_COST_PER_TASK_USD,
      maxTaskDurationSec: e.SF_MAX_TASK_DURATION_SEC,
      maxBrowserActions: e.SF_MAX_BROWSER_ACTIONS,
      maxResearchRequests: e.SF_MAX_RESEARCH_REQUESTS,
    },
    budget: { dailyUsd: e.SF_DAILY_BUDGET_USD, weeklyUsd: e.SF_WEEKLY_BUDGET_USD, monthlyUsd: e.SF_MONTHLY_BUDGET_USD },
    dataDir: e.SF_DATA_DIR?.trim() || ".sf-data",
    allowedOrigins: list(e.SF_ALLOWED_ORIGINS ?? "http://localhost:3000,http://localhost:3001"),
    testDatabaseUrl: e.SF_TEST_DATABASE_URL?.trim() || null,
    productionHosts: [...new Set([...DEFAULT_PRODUCTION_HOSTS, ...list(e.SF_PRODUCTION_HOSTS)])],
  };
}
