import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { RiskLevel } from "../policies/risk.js";
import type { NewWorkItem, PriorityInputs, WorkItem } from "../storage/work-items.js";

// Deterministic, read-only (L0) repository scanner. Encodes the checks from
// docs/software-factory/INITIAL-AUDIT.md so they run on every cycle for free,
// before any paid model call. Findings are "likely" (static evidence) until
// an agent or human reproduces them.

export interface ScanFinding {
  rule: string;
  priority: PriorityInputs;
  severity: WorkItem["severity"];
  backlog: WorkItem["backlog"];
  title: string;
  path: string;
  line: number;
  excerpt: string;
  explanation: string;
}

interface Rule {
  id: string;
  /** Deterministic priority inputs for the transparent ranking model. */
  priority: PriorityInputs;
  severity: WorkItem["severity"];
  backlog: WorkItem["backlog"];
  title: string;
  explanation: string;
  appliesTo: RegExp;
  /** Returns matching line indexes (0-based) for a file. */
  match(lines: string[], text: string): number[];
}

const PRODUCT_CODE = /^(apps\/(web|api)\/src|services|packages\/shared\/src)\/.*\.(tsx?|py)$/;
const TEST_FILE = /(__tests__|\.test\.|\.spec\.|\/tests?\/)/;

function lineMatches(lines: string[], re: RegExp): number[] {
  const out: number[] = [];
  lines.forEach((l, i) => {
    if (re.test(l)) out.push(i);
  });
  return out;
}

export const RULES: Rule[] = [
  {
    id: "SF-RULE-FAKE-DELAY",
    priority: { customerValue: 5, professionalRelevance: 5, usability: 3, timeSavings: 2, differentiation: 1, feasibility: 5, implementationCost: 1, regressionRisk: 1 },
    severity: "high",
    backlog: "defect",
    title: "Artificial delay before showing a result",
    explanation:
      "A fixed sleep before setting a result is the signature of simulated work (audit SF-001). Real work awaits the operation itself. Retry backoff with a computed delay is exempt.",
    appliesTo: /^apps\/web\/src\/.*\.tsx?$/,
    match: (lines) =>
      lineMatches(lines, /new Promise\(\s*\(?\s*(r|res|resolve)\s*\)?\s*=>\s*setTimeout\(\s*\1\s*,\s*\d{3,}\s*\)\s*\)/),
  },
  {
    id: "SF-RULE-FABRICATED-VALIDATION",
    priority: { customerValue: 5, professionalRelevance: 5, usability: 3, timeSavings: 2, differentiation: 2, feasibility: 5, implementationCost: 1, regressionRisk: 1 },
    severity: "critical",
    backlog: "defect",
    title: "Hardcoded engineering validation success message",
    explanation:
      "A literal success claim about clearances, standards, boring/drilling or CNC readiness must be computed from real validation, never hardcoded (audit SF-001).",
    appliesTo: /^apps\/web\/src\/.*\.tsx?$/,
    match: (lines) =>
      lineMatches(
        lines,
        /["'`][^"'`]*\b(validated|passed|meet|meets|compliant|no conflicts|is clear|all clear)\b[^"'`]*\b(KCMA|ANSI|CNC|clearances?|boring|drilling|code|standards?)\b[^"'`]*["'`]/i,
      ).filter((i) => !/\/\/|\*/.test(lines[i]!.trim().slice(0, 2))),
  },
  {
    id: "SF-RULE-HARDCODED-MODEL",
    priority: { customerValue: 2, professionalRelevance: 2, usability: 1, timeSavings: 1, differentiation: 2, feasibility: 5, implementationCost: 1, regressionRisk: 2 },
    severity: "medium",
    backlog: "tech_debt",
    title: "Hardcoded AI model identifier",
    explanation: "Model ids should come from configuration so they can be upgraded, measured and replaced without code changes (audit SF-006).",
    appliesTo: PRODUCT_CODE,
    match: (lines) =>
      lineMatches(lines, /["'](gpt-[0-9][\w.-]*|gpt-image-[\w.-]+|o[134]-[\w-]+|claude-[a-z0-9.-]+|gemini-[0-9][\w.-]*)["']/).filter(
        (i) => !/process\.env|os\.environ|getenv/.test(lines[i]!),
      ),
  },
  {
    id: "SF-RULE-SILENT-CATCH",
    priority: { customerValue: 3, professionalRelevance: 3, usability: 3, timeSavings: 2, differentiation: 1, feasibility: 4, implementationCost: 2, regressionRisk: 2 },
    severity: "medium",
    backlog: "defect",
    title: "Error swallowed without feedback",
    explanation: "An empty catch hides failures from users and from monitoring (audit SF-017). Handle, surface, or comment why ignoring is safe.",
    appliesTo: /^apps\/(web|api)\/src\/.*\.tsx?$/,
    match: (lines) =>
      lineMatches(lines, /catch\s*(\([^)]*\))?\s*\{\s*\}|\.catch\(\s*\(\s*\w*\s*\)\s*=>\s*\{\s*\}\s*\)/),
  },
  {
    id: "SF-RULE-UNSCOPED-DELETE",
    priority: { customerValue: 5, professionalRelevance: 4, usability: 1, timeSavings: 1, differentiation: 1, feasibility: 5, implementationCost: 1, regressionRisk: 2 },
    severity: "high",
    backlog: "defect",
    title: "Delete by id without an organization ownership check",
    explanation:
      "Deleting by bare id is only safe after an org-scoped lookup in the same handler. Without one, a user could delete another organization's data.",
    appliesTo: /^apps\/api\/src\/app\/.*route\.ts$/,
    match: (lines) => {
      const out: number[] = [];
      lines.forEach((l, i) => {
        if (!/prisma\.\w+\.(delete|deleteMany|update)\(\{\s*where:\s*\{\s*id:/.test(l)) return;
        // Look back to the start of the enclosing handler for an org check.
        let start = i;
        while (start > 0 && !/export async function|async function|=>\s*\{$/.test(lines[start]!)) start--;
        const body = lines.slice(start, i).join("\n");
        if (!/orgId/.test(body)) out.push(i);
      });
      return out;
    },
  },
  {
    id: "SF-RULE-STUB-SUCCESS",
    priority: { customerValue: 1, professionalRelevance: 2, usability: 1, timeSavings: 1, differentiation: 1, feasibility: 5, implementationCost: 1, regressionRisk: 1 },
    severity: "low",
    backlog: "tech_debt",
    title: "Stubbed endpoint reports queued/success",
    explanation: "A TODO next to a success/queued response means the endpoint claims work it never does (audit SF-007). Return 501 until implemented.",
    appliesTo: /^services\/.*\.(ts|py)$/,
    match: (lines) => {
      const out: number[] = [];
      lines.forEach((l, i) => {
        if (/TODO/.test(l) && lines.slice(i, i + 6).some((n) => /status["']?\s*:\s*["'](queued|pending|ok|success)/.test(n))) out.push(i);
      });
      return out;
    },
  },
];

const IGNORED_DIRS = new Set(["node_modules", ".next", ".git", ".turbo", "dist", "build", "__pycache__", ".venv", ".sf-data"]);

async function* walk(root: string, dir: string): AsyncGenerator<string> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(root, full);
    else yield relative(root, full).replace(/\\/g, "/");
  }
}

export async function scanRepository(root: string, rules: Rule[] = RULES): Promise<ScanFinding[]> {
  const findings: ScanFinding[] = [];
  for await (const path of walk(root, root)) {
    if (TEST_FILE.test(path)) continue;
    const applicable = rules.filter((r) => r.appliesTo.test(path));
    if (applicable.length === 0) continue;
    const text = await readFile(join(root, path), "utf8");
    const lines = text.split(/\r?\n/);
    for (const rule of applicable) {
      for (const i of rule.match(lines, text)) {
        findings.push({
          rule: rule.id,
          priority: rule.priority,
          severity: rule.severity,
          backlog: rule.backlog,
          title: rule.title,
          path,
          line: i + 1,
          excerpt: lines[i]!.trim().slice(0, 240),
          explanation: rule.explanation,
        });
      }
    }
  }
  return findings;
}

/** One work item per rule+file (multiple lines become evidence). */
export function findingsToWorkItems(findings: ScanFinding[]): NewWorkItem[] {
  const groups = new Map<string, ScanFinding[]>();
  for (const f of findings) {
    const key = `${f.rule}|${f.path}`;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  return [...groups.values()].map((group) => {
    const f = group[0]!;
    return {
      title: `${f.title} — ${f.path.split("/").slice(-3).join("/")}`,
      backlog: f.backlog,
      severity: f.severity,
      confidence: "likely",
      riskLevel: RiskLevel.READ_ONLY,
      summary: `${f.explanation} (rule ${f.rule})`,
      evidence: group.map((g) => `${g.path}:${g.line}  ${g.excerpt}`),
      files: group.map((g) => ({ path: g.path, line: g.line })),
      acceptanceCriteria: [`Rule ${f.rule} reports no match in ${f.path}`, "Behaviour verified by a test or reproduction"],
      priority: f.priority,
      source: { agentId: "static-scanner", kind: "static-scan" },
    };
  });
}
