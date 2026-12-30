import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { CycleResult } from "../orchestrator/cycle.js";
import type { UsageRecord } from "../providers/gateway.js";
import { priorityScore, type WorkItem } from "../storage/work-items.js";

// Executive report. Every number is labelled with where it came from; data
// the factory doesn't have is shown as unavailable, never estimated.

async function usage(dataDir: string): Promise<UsageRecord[]> {
  const text = await readFile(join(dataDir, "usage.jsonl"), "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map((l) => JSON.parse(l) as UsageRecord);
}

export function rankItems(items: WorkItem[]): (WorkItem & { score: number | null })[] {
  return items
    .map((i) => ({ ...i, score: i.priority ? priorityScore(i.priority, i.confidence, i.severity).score : null }))
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || a.severity.localeCompare(b.severity));
}

export async function renderReport(opts: { dataDir: string; items: WorkItem[]; cycle?: CycleResult; commit: string }): Promise<string> {
  const records = await usage(opts.dataDir);
  const live = records.filter((r) => r.live);
  const liveUsd = live.reduce((s, r) => s + r.usd, 0);
  const byModel = new Map<string, { calls: number; ok: number; usd: number; latency: number }>();
  for (const r of live) {
    const key = `${r.role} → ${r.provider}:${r.model}`;
    const m = byModel.get(key) ?? { calls: 0, ok: 0, usd: 0, latency: 0 };
    m.calls++;
    if (r.ok) m.ok++;
    m.usd += r.usd;
    m.latency += r.latencyMs;
    byModel.set(key, m);
  }
  const open = opts.items.filter((i) => !["done", "rejected", "false_positive"].includes(i.status));
  const count = (pred: (i: WorkItem) => boolean) => open.filter(pred).length;
  const ranked = rankItems(open).slice(0, 15);

  const lines = [
    `# Software Factory report`,
    ``,
    `Commit \`${opts.commit}\` · generated ${new Date().toISOString()}`,
    ``,
    `## Backlog (open)`,
    ``,
    `| Critical | High | Medium | Low | Info | Verified | Likely | Hypothesis |`,
    `|---|---|---|---|---|---|---|---|`,
    `| ${count((i) => i.severity === "critical")} | ${count((i) => i.severity === "high")} | ${count((i) => i.severity === "medium")} | ${count((i) => i.severity === "low")} | ${count((i) => i.severity === "info")} | ${count((i) => i.confidence === "verified")} | ${count((i) => i.confidence === "likely")} | ${count((i) => i.confidence === "hypothesis")} |`,
    ``,
    `### Top priorities`,
    ``,
    `| Score | Severity | Confidence | Backlog | Item | Source |`,
    `|---|---|---|---|---|---|`,
    ...ranked.map((i) => `| ${i.score ?? "—"} | ${i.severity} | ${i.confidence} | ${i.backlog} | ${i.id} ${i.title.replace(/\|/g, "/")} | ${i.source.agentId} |`),
    ``,
  ];
  if (opts.cycle) {
    const c = opts.cycle;
    lines.push(
      `## Last cycle (${c.trigger})`,
      ``,
      c.aborted ? `**Aborted:** ${c.aborted}` : `Static scan: ${c.scan.findings} findings, ${c.scan.newItems} new backlog items.`,
      c.benchmark
        ? `Design benchmark (**fixture mode — evaluator self-tests, not model performance**): ${c.benchmark.evaluated} evaluated, ${c.benchmark.passed} passed, ${c.benchmark.failed} failed, ${c.benchmark.notRun} not run.`
        : `Design benchmark: not run.`,
      `Agents: ${c.agents.map((a) => `${a.agentId} (${a.status}${a.live ? "" : ", mock"}${a.reason ? `: ${a.reason}` : ""})`).join("; ") || "none due"}.`,
      c.skippedAgents.length ? `Skipped: ${c.skippedAgents.map((s) => `${s.id} — ${s.reason}`).join("; ")}.` : ``,
      `Repairs: ${c.repairs}.`,
      ``,
    );
  }
  lines.push(
    `## AI usage (live calls only)`,
    ``,
    live.length === 0
      ? `No live model calls recorded — all agent output so far came from the deterministic mock provider.`
      : `Total: ${live.length} calls, $${liveUsd.toFixed(4)}.`,
    ``,
    ...(byModel.size
      ? [
          `| Role → model | Calls | Success | Avg latency | Cost |`,
          `|---|---|---|---|---|`,
          ...[...byModel].map(([k, m]) => `| ${k} | ${m.calls} | ${Math.round((m.ok / m.calls) * 100)}% | ${Math.round(m.latency / m.calls)} ms | $${m.usd.toFixed(4)} |`),
        ]
      : []),
    ``,
    `## Not available yet`,
    ``,
    `Customer metrics (registrations, activation, retention) live in the product's admin report (/admin/retention) and are not copied here. Browser journeys, visual regression and performance baselines start with ROADMAP M2.`,
  );
  return lines.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n") + "\n";
}
