import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { RiskLevel } from "../policies/risk.js";
import { redactDeep } from "../security/redact.js";
import { withFileLock } from "./file-lock.js";

// Engineering backlog (Part 14) — separate queues, one schema. Stored as
// JSON in the factory data dir, never in the product database.

export const BACKLOGS = ["defect", "ux", "capability", "tech_debt", "research", "experiment", "manufacturing"] as const;
export const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
export const STATUSES = [
  "proposed", // discovered, not yet reproduced
  "confirmed", // reproduced with evidence
  "false_positive",
  "planned",
  "in_progress",
  "blocked", // repair attempts exhausted or needs a human
  "review",
  "done",
  "rejected",
] as const;
export const CONFIDENCE = ["verified", "likely", "hypothesis"] as const;

const score = z.number().int().min(1).max(5);

export const prioritySchema = z.object({
  customerValue: score,
  professionalRelevance: score,
  usability: score,
  timeSavings: score,
  differentiation: score,
  feasibility: score,
  implementationCost: score, // 5 = very expensive
  regressionRisk: score, // 5 = very risky
});
export type PriorityInputs = z.infer<typeof prioritySchema>;

export const workItemSchema = z.object({
  id: z.string(),
  fingerprint: z.string(),
  title: z.string().min(3).max(200),
  backlog: z.enum(BACKLOGS),
  severity: z.enum(SEVERITIES),
  status: z.enum(STATUSES),
  confidence: z.enum(CONFIDENCE),
  riskLevel: z.nativeEnum(RiskLevel),
  summary: z.string().max(4_000),
  evidence: z.array(z.string().max(2_000)).max(50),
  files: z.array(z.object({ path: z.string(), line: z.number().int().positive().optional() })).max(50),
  acceptanceCriteria: z.array(z.string().max(500)).max(30),
  priority: prioritySchema.optional(),
  source: z.object({ agentId: z.string(), kind: z.enum(["static-scan", "agent", "human", "audit", "evaluation"]) }),
  attempts: z.number().int().min(0),
  blocker: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type WorkItem = z.infer<typeof workItemSchema>;
export type NewWorkItem = Omit<WorkItem, "id" | "fingerprint" | "status" | "attempts" | "createdAt" | "updatedAt"> & {
  status?: WorkItem["status"];
};

/** Transparent priority model. Every term is visible in the breakdown so
 *  the ranking can be explained and challenged. Range ≈ 0–100. */
export function priorityScore(p: PriorityInputs, confidence: WorkItem["confidence"], severity: WorkItem["severity"]): {
  score: number;
  breakdown: Record<string, number>;
} {
  const value =
    p.customerValue * 3 + p.professionalRelevance * 2 + p.usability * 2 + p.timeSavings * 2 + p.differentiation * 1;
  const effort = p.implementationCost * 1.5 + p.regressionRisk * 1.5 - p.feasibility;
  const confidenceFactor = confidence === "verified" ? 1 : confidence === "likely" ? 0.75 : 0.45;
  const severityBoost = { critical: 25, high: 12, medium: 5, low: 0, info: -5 }[severity];
  const raw = (value * 1.6 - effort * 2) * confidenceFactor + severityBoost;
  const scoreValue = Math.max(0, Math.min(100, Math.round(raw)));
  return { score: scoreValue, breakdown: { value, effort, confidenceFactor, severityBoost, raw: Math.round(raw * 10) / 10 } };
}

/** Same title + backlog + primary file = same item (avoids rediscovery). */
export function workItemFingerprint(item: Pick<WorkItem, "title" | "backlog" | "files">): string {
  const primary = item.files[0]?.path ?? "";
  const norm = item.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return createHash("sha256").update(`${item.backlog}|${primary}|${norm}`).digest("hex").slice(0, 16);
}

export class WorkItemStore {
  private readonly path: string;

  constructor(dataDir: string, private readonly now: () => Date = () => new Date()) {
    this.path = join(dataDir, "work-items.json");
  }

  async list(): Promise<WorkItem[]> {
    const text = await readFile(this.path, "utf8").catch((e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? "[]" : Promise.reject(e)));
    return z.array(workItemSchema).parse(JSON.parse(text));
  }

  /** Inserts, or returns the existing item with the same fingerprint (and
   *  appends any new evidence) — previously rejected items are not reopened
   *  without new evidence. */
  async upsert(input: NewWorkItem): Promise<{ item: WorkItem; created: boolean }> {
    return withFileLock(this.path, async () => {
      const items = await this.list();
      const clean = redactDeep(input);
      const fp = workItemFingerprint(clean);
      const existing = items.find((i) => i.fingerprint === fp);
      const ts = this.now().toISOString();
      if (existing) {
        const newEvidence = clean.evidence.filter((e) => !existing.evidence.includes(e));
        if (newEvidence.length > 0) {
          existing.evidence.push(...newEvidence);
          existing.updatedAt = ts;
          await this.save(items);
        }
        return { item: existing, created: false };
      }
      const item = workItemSchema.parse({
        ...clean,
        id: `WI-${randomUUID().slice(0, 8)}`,
        fingerprint: fp,
        status: clean.status ?? "proposed",
        attempts: 0,
        createdAt: ts,
        updatedAt: ts,
      });
      items.push(item);
      await this.save(items);
      return { item, created: true };
    });
  }

  async update(id: string, patch: Partial<Pick<WorkItem, "status" | "attempts" | "blocker" | "evidence" | "priority" | "confidence">>): Promise<WorkItem> {
    return withFileLock(this.path, async () => {
      const items = await this.list();
      const item = items.find((i) => i.id === id);
      if (!item) throw new Error(`Unknown work item ${id}`);
      Object.assign(item, redactDeep(patch), { updatedAt: this.now().toISOString() });
      workItemSchema.parse(item);
      await this.save(items);
      return item;
    });
  }

  private async save(items: WorkItem[]): Promise<void> {
    await writeFile(this.path, JSON.stringify(items, null, 2));
  }
}
