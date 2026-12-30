import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENTS } from "./agents/definitions.js";
import { createFactory, currentCommit, KNOWLEDGE_DIR, loadFactoryEnvFile, REPO_ROOT } from "./bootstrap.js";
import { recordBenchmark, runBenchmark } from "./evaluations/design/benchmark.js";
import { runCycle } from "./orchestrator/cycle.js";
import { RISK_LABEL } from "./policies/risk.js";
import { MODEL_ROLES } from "./providers/gateway.js";
import { renderReport } from "./reporting/report.js";
import { findingsToWorkItems, scanRepository } from "./tools/static-scan.js";

// Usage: npm run sf -- <command> [options]
//   status                      configuration, kill switches, model routing, budget
//   scan                        deterministic repository scan → backlog
//   eval [--mode fixture|replay] [--include-holdout]
//   run [--scheduled]           one engineering cycle
//   report                      write the executive report
//   audit-verify                verify the hash-chained audit log
//   approve <fingerprint-file> --by human:<name>   (interactive terminals only)

const args = process.argv.slice(2);
const command = args[0] ?? "status";
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

loadFactoryEnvFile();
const factory = createFactory();
const { config, audit, workItems, gateway, budget } = factory;
const commit = currentCommit();

async function main(): Promise<void> {
  switch (command) {
    case "status": {
      const spent = await budget.spent();
      console.log(`Software Factory @ ${commit}`);
      console.log(`  enabled (scheduled runs): ${config.enabled}   emergency stop: ${config.emergencyStop}`);
      console.log(`  live AI: ${config.liveAi}   repairs: ${config.autonomousRepairs}   auto-merge: ${config.autoMerge}   research: ${config.externalResearch}   production writes: ${config.productionWrites}`);
      console.log(`  budget used: day $${spent.day.toFixed(4)}/${config.budget.dailyUsd}  week $${spent.week.toFixed(4)}/${config.budget.weeklyUsd}  month $${spent.month.toFixed(4)}/${config.budget.monthlyUsd}`);
      console.log(`  data dir: ${config.dataDir}`);
      console.log("  model routing:");
      for (const role of MODEL_ROLES) {
        const d = gateway.describe(role);
        const route = d.route ? `${d.route.provider}:${d.route.model}` : "(not configured)";
        const state = !d.live ? "mock (live AI off)" : !d.configured ? "NO CREDENTIALS" : !d.priced ? "NO PRICE — blocked" : "live";
        console.log(`    ${role.padEnd(20)} ${route.padEnd(38)} ${state}`);
      }
      console.log("  agents:");
      for (const a of AGENTS) console.log(`    ${a.id.padEnd(26)} ${a.cadence.padEnd(10)} ${RISK_LABEL[a.maxRiskLevel]}`);
      return;
    }
    case "scan": {
      const findings = await scanRepository(REPO_ROOT);
      let created = 0;
      for (const item of findingsToWorkItems(findings)) if ((await workItems.upsert(item)).created) created++;
      await audit.append("system", "scan.completed", { findings: findings.length, created });
      for (const f of findings) console.log(`${f.severity.padEnd(8)} ${f.rule.padEnd(30)} ${f.path}:${f.line}`);
      console.log(`\n${findings.length} findings, ${created} new backlog items.`);
      return;
    }
    case "eval": {
      const mode = (option("mode") ?? "fixture") as "fixture" | "replay";
      if (mode !== "fixture" && mode !== "replay") throw new Error("Only fixture and replay modes are available (live: ROADMAP M2).");
      const run = await runBenchmark({ mode, includeHoldout: flag("include-holdout") });
      await recordBenchmark(config.dataDir, run, commit);
      await audit.append("system", "benchmark.completed", { mode, summary: run.summary });
      console.log(`Design benchmark — ${mode.toUpperCase()} mode (${mode === "fixture" ? "evaluator self-tests, NOT model performance" : `recorded outputs of: ${run.generator}`})`);
      for (const r of run.results) {
        console.log(`  ${r.scenarioId}  ${r.status.padEnd(7)} ${r.status === "not_run" ? "" : String(r.score).padStart(3)}  ${r.violations.map((v) => v.rule).join(", ")}`);
      }
      console.log(run.summary);
      return;
    }
    case "run": {
      const result = await runCycle(
        { config, repoRoot: REPO_ROOT, knowledgeDir: KNOWLEDGE_DIR, gateway, workItems, audit, commit },
        flag("scheduled") ? "scheduled" : "manual",
      );
      const report = await renderReport({ dataDir: config.dataDir, items: await workItems.list(), cycle: result, commit });
      await writeReport(report);
      console.log(report);
      return;
    }
    case "report": {
      const report = await renderReport({ dataDir: config.dataDir, items: await workItems.list(), commit });
      await writeReport(report);
      console.log(report);
      return;
    }
    case "audit-verify": {
      const broken = await audit.verify();
      console.log(broken === null ? "Audit log intact." : `Audit log BROKEN at record ${broken}.`);
      if (broken !== null) process.exitCode = 2;
      return;
    }
    case "approve": {
      // Human approvals for protected (L3) operations. Interactive-only so an
      // agent running non-interactively cannot approve its own work.
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("approve must be run by a human in an interactive terminal");
      const file = args[1];
      const by = option("by");
      if (!file || !by?.startsWith("human:")) throw new Error("usage: approve <operation.json> --by human:<name>");
      const { fingerprint } = await import("./policies/risk.js");
      const op = JSON.parse(await readFile(file, "utf8"));
      const path = join(config.dataDir, "approvals.json");
      const approvals = JSON.parse(await readFile(path, "utf8").catch(() => "[]")) as unknown[];
      const approval = { approvedBy: by, operationFingerprint: fingerprint(op), approvedAt: new Date().toISOString() };
      approvals.push(approval);
      await mkdir(config.dataDir, { recursive: true });
      await writeFile(path, JSON.stringify(approvals, null, 2));
      await audit.append(by, "approval.granted", approval);
      console.log("Approved:", approval);
      return;
    }
    default:
      throw new Error(`Unknown command "${command}"`);
  }
}

async function writeReport(report: string): Promise<void> {
  const dir = join(config.dataDir, "reports");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${new Date().toISOString().slice(0, 10)}-${commit}.md`), report);
}

main().catch(async (err) => {
  await audit.append("system", "cli.error", { command, error: (err as Error).message }).catch(() => undefined);
  console.error(`sf ${command}: ${(err as Error).message}`);
  process.exitCode = 1;
});
