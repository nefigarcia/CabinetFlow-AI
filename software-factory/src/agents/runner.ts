import { randomUUID } from "node:crypto";
import { z } from "zod";
import { decide, RiskLevel, type Operation } from "../policies/risk.js";
import type { ModelGateway } from "../providers/gateway.js";
import { ProviderError, type StructuredSchema } from "../providers/types.js";
import { untrusted } from "../security/redact.js";
import type { AuditLog } from "../storage/audit-log.js";
import { BACKLOGS, SEVERITIES, prioritySchema, type WorkItemStore } from "../storage/work-items.js";
import type { KnowledgeEntry } from "../knowledge/knowledge-base.js";
import type { AgentDefinition } from "./definitions.js";

// Runs one analysis agent (L0/L1 reasoning) against a structured task.
// Model output is parsed against a strict schema, then every finding is
// downgraded to "hypothesis" unless the agent attached concrete evidence —
// model agreement or confidence is never treated as verification.

const findingSchema = z.object({
  title: z.string().min(3).max(200),
  backlog: z.enum(BACKLOGS),
  severity: z.enum(SEVERITIES),
  summary: z.string().max(4_000),
  evidence: z.array(z.string().max(2_000)).max(20),
  files: z.array(z.object({ path: z.string(), line: z.number().int().positive().nullable() })).max(20),
  acceptanceCriteria: z.array(z.string().max(500)).max(15),
  priority: prioritySchema,
});

export const agentOutputSchema = z.object({
  findings: z.array(findingSchema).max(25),
  notes: z.string().max(4_000),
});
export type AgentOutput = z.infer<typeof agentOutputSchema>;

const int15 = { type: "integer", enum: [1, 2, 3, 4, 5] };
export const AGENT_OUTPUT: StructuredSchema<AgentOutput> = {
  name: "agent_findings",
  validate: (v) => agentOutputSchema.parse(v),
  jsonSchema: {
    type: "object",
    additionalProperties: false,
    required: ["findings", "notes"],
    properties: {
      notes: { type: "string" },
      findings: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["title", "backlog", "severity", "summary", "evidence", "files", "acceptanceCriteria", "priority"],
          properties: {
            title: { type: "string" },
            backlog: { type: "string", enum: [...BACKLOGS] },
            severity: { type: "string", enum: [...SEVERITIES] },
            summary: { type: "string" },
            evidence: { type: "array", items: { type: "string" } },
            files: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["path", "line"],
                properties: { path: { type: "string" }, line: { anyOf: [{ type: "integer" }, { type: "null" }] } },
              },
            },
            acceptanceCriteria: { type: "array", items: { type: "string" } },
            priority: {
              type: "object",
              additionalProperties: false,
              required: [
                "customerValue",
                "professionalRelevance",
                "usability",
                "timeSavings",
                "differentiation",
                "feasibility",
                "implementationCost",
                "regressionRisk",
              ],
              properties: {
                customerValue: int15,
                professionalRelevance: int15,
                usability: int15,
                timeSavings: int15,
                differentiation: int15,
                feasibility: int15,
                implementationCost: int15,
                regressionRisk: int15,
              },
            },
          },
        },
      },
    },
  },
};

export interface AgentTask {
  objective: string;
  /** Trusted, structured context written by the factory itself. */
  context: string;
  /** Untrusted material (source excerpts, logs, browser text, research). */
  evidence: { source: string; content: string }[];
  images?: { mediaType: "image/png" | "image/jpeg"; base64: string }[];
}

export interface AgentRunResult {
  runId: string;
  agentId: string;
  status: "completed" | "skipped" | "failed";
  reason?: string;
  findingsRecorded: number;
  findingsDeduplicated: number;
  live: boolean;
}

export function buildPrompt(agent: AgentDefinition, task: AgentTask, knowledge: KnowledgeEntry[]): { system: string; prompt: string } {
  const system = [
    `You are the ${agent.name} for CabinetFlow AI, a professional cabinet design, engineering and manufacturing SaaS.`,
    `Mission: ${agent.mission}`,
    `Focus areas: ${agent.focus.join("; ")}.`,
    "Rules:",
    ...agent.rules.map((r) => `- ${r}`),
    "Respond only with JSON matching the provided schema. Return an empty findings array when nothing is supported by the evidence.",
  ].join("\n");

  const kb = knowledge.length
    ? knowledge.map((k) => `- [${k.kind}/${k.confidence}] ${k.title}: ${k.body.slice(0, 600)}`).join("\n")
    : "(none)";
  const prompt = [
    `Objective: ${task.objective}`,
    "",
    "Factory context:",
    task.context,
    "",
    "Relevant prior knowledge (do not re-propose rejected ideas without new evidence):",
    kb,
    "",
    "Evidence:",
    ...task.evidence.map((e) => untrusted(e.source, e.content)),
  ].join("\n");
  return { system, prompt };
}

export async function runAnalysisAgent(deps: {
  agent: AgentDefinition;
  task: AgentTask;
  knowledge: KnowledgeEntry[];
  gateway: ModelGateway;
  workItems: WorkItemStore;
  audit: AuditLog;
  maxFindings: number;
}): Promise<AgentRunResult> {
  const { agent, task, gateway, workItems, audit } = deps;
  const runId = `run-${randomUUID().slice(0, 8)}`;
  const live = gateway.describe(agent.modelRole).live;

  // The analysis itself is a model call + report: L0. Checked like any op.
  const op: Operation = { kind: "ai-call" };
  const decision = decide(op, { agentId: agent.id, agentMaxLevel: agent.maxRiskLevel, isolatedWorkspace: true });
  await audit.append(agent.id, "policy.decision", { runId, op, decision });
  if (!decision.allowed) return { runId, agentId: agent.id, status: "skipped", reason: decision.reason, findingsRecorded: 0, findingsDeduplicated: 0, live };

  const { system, prompt } = buildPrompt(agent, task, deps.knowledge);
  let output: AgentOutput;
  try {
    const res = await gateway.generate(
      { taskId: runId, agentId: agent.id, role: agent.modelRole },
      { system, prompt, images: task.images, schema: AGENT_OUTPUT, maxOutputTokens: 16_000, timeoutMs: 300_000 },
    );
    output = res.parsed!;
  } catch (err) {
    const reason = err instanceof ProviderError ? `${err.kind}: ${err.message}` : (err as Error).message;
    await audit.append(agent.id, "agent.failed", { runId, reason });
    return { runId, agentId: agent.id, status: "failed", reason, findingsRecorded: 0, findingsDeduplicated: 0, live };
  }

  let recorded = 0;
  let deduped = 0;
  for (const f of output.findings.slice(0, deps.maxFindings)) {
    const hasEvidence = f.evidence.length > 0 && f.files.length > 0;
    const { item, created } = await workItems.upsert({
      title: f.title,
      backlog: f.backlog,
      severity: f.severity,
      // Mock output is never evidence; model output is at most "likely".
      confidence: !live ? "hypothesis" : hasEvidence ? "likely" : "hypothesis",
      riskLevel: f.backlog === "manufacturing" ? RiskLevel.PROTECTED : RiskLevel.CONTROLLED,
      summary: live ? f.summary : `[MOCK OUTPUT — not a model judgement] ${f.summary}`,
      evidence: f.evidence,
      files: f.files.map((x) => ({ path: x.path, ...(x.line ? { line: x.line } : {}) })),
      acceptanceCriteria: f.acceptanceCriteria,
      priority: f.priority,
      source: { agentId: agent.id, kind: "agent" },
    });
    if (created) recorded++;
    else deduped++;
    await audit.append(agent.id, created ? "workitem.created" : "workitem.deduplicated", { runId, id: item.id });
  }
  await audit.append(agent.id, "agent.completed", { runId, live, recorded, deduped });
  return { runId, agentId: agent.id, status: "completed", findingsRecorded: recorded, findingsDeduplicated: deduped, live };
}
