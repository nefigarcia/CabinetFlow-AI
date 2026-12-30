import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENTS, type AgentDefinition, type Cadence } from "../agents/definitions.js";
import { runAnalysisAgent, type AgentRunResult } from "../agents/runner.js";
import type { FactoryConfig } from "../config/env.js";
import { recordBenchmark, runBenchmark, type BenchmarkRun } from "../evaluations/design/benchmark.js";
import { loadKnowledge, relevantKnowledge } from "../knowledge/knowledge-base.js";
import type { ModelGateway } from "../providers/gateway.js";
import { assertIsolatedEnvironment } from "../security/environment.js";
import type { AuditLog } from "../storage/audit-log.js";
import type { WorkItemStore } from "../storage/work-items.js";
import { findingsToWorkItems, scanRepository } from "../tools/static-scan.js";

// One engineering cycle:
//   0. guards — emergency stop, master switch (scheduled runs), isolation
//   1. deterministic phase (free): static scan → backlog; design benchmark
//      on recorded fixtures/replays → history
//   2. agent phase (budget-gated, mock unless SF_LIVE_AI_ENABLED): agents
//      whose cadence is due, bounded by concurrency and issue limits
//   3. report
//
// Autonomous repairs (implement → test → review on an isolated branch) are
// a later milestone (ROADMAP M3); with SF_AUTONOMOUS_REPAIRS_ENABLED=true
// this cycle records that repairs are not yet available instead of
// pretending to perform them.

const CADENCE_MS: Record<Cadence, number> = {
  every_cycle: 0,
  daily: 20 * 3_600_000,
  weekly: 6.5 * 86_400_000,
  on_demand: Number.POSITIVE_INFINITY,
};

export interface CycleDeps {
  config: FactoryConfig;
  repoRoot: string;
  knowledgeDir: string;
  gateway: ModelGateway;
  workItems: WorkItemStore;
  audit: AuditLog;
  commit: string;
  now?: () => Date;
}

export interface CycleResult {
  startedAt: string;
  finishedAt: string;
  trigger: "scheduled" | "manual";
  aborted?: string;
  scan: { findings: number; newItems: number };
  benchmark: BenchmarkRun["summary"] | null;
  agents: AgentRunResult[];
  skippedAgents: { id: string; reason: string }[];
  repairs: string;
}

interface State {
  lastRun: Record<string, string>;
}

async function loadState(dataDir: string): Promise<State> {
  try {
    return JSON.parse(await readFile(join(dataDir, "state.json"), "utf8")) as State;
  } catch {
    return { lastRun: {} };
  }
}

export function dueAgents(state: State, now: Date, agents: AgentDefinition[] = AGENTS): AgentDefinition[] {
  return agents.filter((a) => {
    if (a.cadence === "on_demand") return false; // only run when handed a task
    const last = state.lastRun[a.id];
    return !last || now.getTime() - Date.parse(last) >= CADENCE_MS[a.cadence];
  });
}

/** Small, trusted repository summary — never the whole repo. */
function repositoryContext(config: FactoryConfig, commit: string): string {
  return [
    `Repository: CabinetFlow AI monorepo at commit ${commit}.`,
    "Apps: apps/web (Next.js 14, React, Zustand, Tailwind, Three.js/R3F editor), apps/api (Next.js API routes, Prisma/MySQL).",
    "Packages: packages/shared (domain logic, Zod schemas, deterministic room-design planner, onboarding), packages/db (Prisma schema + migrations).",
    "Services: cad-service / ai-service (FastAPI), cnc-service, render-service (stub), collab-service.",
    "Known audit: docs/software-factory/INITIAL-AUDIT.md.",
    `Factory mode: ${config.liveAi ? "LIVE models" : "deterministic mock (outputs are not model judgements)"}.`,
  ].join("\n");
}

export async function runCycle(deps: CycleDeps, trigger: "scheduled" | "manual"): Promise<CycleResult> {
  const now = deps.now ?? (() => new Date());
  const { config, audit } = deps;
  const result: CycleResult = {
    startedAt: now().toISOString(),
    finishedAt: "",
    trigger,
    scan: { findings: 0, newItems: 0 },
    benchmark: null,
    agents: [],
    skippedAgents: [],
    repairs: config.autonomousRepairs ? "requested but not yet available (ROADMAP M3) — nothing was changed" : "disabled",
  };
  const finish = async (aborted?: string) => {
    result.finishedAt = now().toISOString();
    if (aborted) result.aborted = aborted;
    await audit.append("system", "cycle.finished", { trigger, aborted: aborted ?? null });
    return result;
  };

  await audit.append("system", "cycle.started", { trigger, commit: deps.commit, live: config.liveAi });
  if (config.emergencyStop) return finish("SF_EMERGENCY_STOP is set");
  if (trigger === "scheduled" && !config.enabled) return finish("SOFTWARE_FACTORY_ENABLED is false");
  assertIsolatedEnvironment(config);

  // 1. Deterministic phase.
  const findings = await scanRepository(deps.repoRoot);
  result.scan.findings = findings.length;
  for (const item of findingsToWorkItems(findings).slice(0, 200)) {
    const { created } = await deps.workItems.upsert(item);
    if (created) result.scan.newItems++;
  }
  const bench = await runBenchmark({ mode: "fixture" });
  await recordBenchmark(config.dataDir, bench, deps.commit);
  result.benchmark = bench.summary;

  // 2. Agent phase.
  const state = await loadState(config.dataDir);
  const knowledge = await loadKnowledge(deps.knowledgeDir);
  const candidates = dueAgents(state, now());
  const runnable: AgentDefinition[] = [];
  for (const a of candidates) {
    if (a.needsTestEnvironment) result.skippedAgents.push({ id: a.id, reason: "needs the isolated test environment (ROADMAP M2)" });
    else if (a.needsExternalResearch && !config.externalResearch) result.skippedAgents.push({ id: a.id, reason: "SF_EXTERNAL_RESEARCH_ENABLED is false" });
    else runnable.push(a);
  }
  const backlog = (await deps.workItems.list()).filter((i) => i.status === "proposed" || i.status === "confirmed");
  const evidence = backlog.slice(0, 20).map((i) => ({ source: `backlog:${i.id}`, content: `${i.title}\n${i.summary}\n${i.evidence.slice(0, 5).join("\n")}` }));

  for (let i = 0; i < runnable.length; i += config.limits.maxConcurrentAgents) {
    const batch = runnable.slice(i, i + config.limits.maxConcurrentAgents);
    const runs = await Promise.all(
      batch.map((agent) =>
        runAnalysisAgent({
          agent,
          task: {
            objective: agent.mission,
            context: repositoryContext(config, deps.commit),
            evidence,
          },
          knowledge: relevantKnowledge(knowledge, [...agent.focus.join(" ").split(/\W+/), agent.id].filter((w) => w.length > 3)),
          gateway: deps.gateway,
          workItems: deps.workItems,
          audit,
          maxFindings: config.limits.maxIssuesPerRun,
        }),
      ),
    );
    for (const r of runs) {
      result.agents.push(r);
      if (r.status === "completed") state.lastRun[r.agentId] = now().toISOString();
    }
  }
  await mkdir(config.dataDir, { recursive: true });
  await writeFile(join(config.dataDir, "state.json"), JSON.stringify(state, null, 2));
  return finish();
}
