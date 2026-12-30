import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BudgetManager } from "./budget/budget-manager.js";
import { loadPricing } from "./budget/pricing.js";
import { loadConfig, type FactoryConfig } from "./config/env.js";
import { AnthropicProvider } from "./providers/anthropic.js";
import { loadRoutes, ModelGateway } from "./providers/gateway.js";
import { MockProvider } from "./providers/mock.js";
import { OpenAIProvider } from "./providers/openai.js";
import { AuditLog } from "./storage/audit-log.js";
import { WorkItemStore } from "./storage/work-items.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const FACTORY_ROOT = resolve(HERE, "..");
export const REPO_ROOT = resolve(FACTORY_ROOT, "..");
export const KNOWLEDGE_DIR = join(REPO_ROOT, "docs/software-factory/knowledge");

/** Loads software-factory/.env (and ONLY that file) without overriding
 *  variables already set by Docker / CI. */
export function loadFactoryEnvFile(env: NodeJS.ProcessEnv = process.env): void {
  const path = join(FACTORY_ROOT, ".env");
  if (!existsSync(path)) return;
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    if (env[key] === undefined) env[key] = value;
  }
}

export function currentCommit(): string {
  // Container images have no .git; the build passes the commit in.
  if (process.env.SF_COMMIT && process.env.SF_COMMIT !== "unknown") return process.env.SF_COMMIT;
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

export interface Factory {
  config: FactoryConfig;
  gateway: ModelGateway;
  budget: BudgetManager;
  workItems: WorkItemStore;
  audit: AuditLog;
}

export function createFactory(env: NodeJS.ProcessEnv = process.env): Factory {
  const config = loadConfig(env);
  const dataDir = resolve(FACTORY_ROOT, config.dataDir);
  const cfg = { ...config, dataDir };
  const budget = new BudgetManager(join(dataDir, "budget-ledger.jsonl"), {
    dailyUsd: cfg.budget.dailyUsd,
    weeklyUsd: cfg.budget.weeklyUsd,
    monthlyUsd: cfg.budget.monthlyUsd,
    maxCostPerTaskUsd: cfg.limits.maxCostPerTaskUsd,
  });
  const gateway = new ModelGateway(
    cfg,
    { anthropic: new AnthropicProvider(env), openai: new OpenAIProvider(env) },
    loadRoutes(env),
    loadPricing(),
    budget,
    // Offline default: agents get an explicit "no findings" answer instead
    // of invented ones; reports label all of it as mock output.
    new MockProvider((req) =>
      req.schema?.name === "agent_findings"
        ? { findings: [], notes: "Deterministic mock: no model was called. Enable SF_LIVE_AI_ENABLED for real analysis." }
        : undefined,
    ),
  );
  return { config: cfg, gateway, budget, workItems: new WorkItemStore(dataDir), audit: new AuditLog(dataDir) };
}
