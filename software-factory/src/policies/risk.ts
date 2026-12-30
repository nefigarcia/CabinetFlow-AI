// Risk-based autonomy policy (Software Factory Part 18), enforced in code.
//
//   L0 READ_ONLY   — automatic
//   L1 LOW         — automatic inside an isolated workspace
//   L2 CONTROLLED  — implement + test on an isolated branch; human release review
//   L3 PROTECTED   — explicit human authorization BEFORE behavioural change
//   L4 PROHIBITED  — never, regardless of approvals
//
// Unknown or ambiguous operations classify as PROTECTED. This file, the
// budget manager and the security module are themselves protected paths, so
// no agent can loosen them as part of ordinary work.

export enum RiskLevel {
  READ_ONLY = 0,
  LOW = 1,
  CONTROLLED = 2,
  PROTECTED = 3,
  PROHIBITED = 4,
}

export const RISK_LABEL: Record<RiskLevel, string> = {
  [RiskLevel.READ_ONLY]: "L0 read-only",
  [RiskLevel.LOW]: "L1 low-risk",
  [RiskLevel.CONTROLLED]: "L2 controlled",
  [RiskLevel.PROTECTED]: "L3 protected",
  [RiskLevel.PROHIBITED]: "L4 prohibited",
};

export type ChangeKind = "style" | "copy" | "test" | "docs" | "component" | "logic" | "unknown";

export type Operation =
  | { kind: "read"; path?: string }
  | { kind: "analyze" }
  | { kind: "report" }
  | { kind: "research"; url?: string }
  | { kind: "ai-call" }
  | { kind: "edit"; paths: string[]; change: ChangeKind }
  | { kind: "command"; command: string }
  | { kind: "browser"; origin: string; destructive?: boolean }
  | { kind: "db"; target: "test" | "production"; action: "read" | "write" | "migrate" | "reset" | "delete" }
  | { kind: "git"; action: "branch" | "commit" | "push-branch" | "open-pr" | "merge" | "push-main" | "force-push" | "bypass-protection" }
  | { kind: "deploy"; target: "preview" | "production" }
  | { kind: "policy-change"; target: "permissions" | "budget" | "release-gate" | "baseline" | "policy" | "security" | "audit-log" }
  | { kind: string; [k: string]: unknown };

export interface Classification {
  level: RiskLevel;
  reasons: string[];
}

// ─── Path rules ─────────────────────────────────────────────────────────

/** Paths whose behaviour is protected (L3). Regexes over repo-relative,
 *  forward-slash paths. */
const PROTECTED_PATHS: [RegExp, string][] = [
  [/^packages\/db\//, "database schema / migrations"],
  [/^apps\/api\/src\/(middleware\.ts|lib\/(auth|authz|context|scenePlatformAdmin|server-config)\.ts)$/, "authentication / authorization"],
  [/^apps\/api\/src\/lib\/account\//, "accounts / sessions"],
  [/^apps\/api\/src\/app\/api\/(auth|admin|team|cron|webhooks|organization)\//, "auth, admin, tenancy or infrastructure routes"],
  [/^apps\/web\/src\/(lib\/authz|store\/auth)\.ts$/, "client authorization state"],
  [/^services\/(cad|cnc)-service\//, "CAD geometry / CNC"],
  [/^apps\/api\/src\/lib\/(parts|cutlist|hardware-bom|effective-profile|effective-systems|profiles|systems|system-assignment|profile-assignment|cabinet-parameters)\.ts$/, "manufacturing calculations"],
  [/^apps\/api\/src\/app\/api\/projects\/\[id\]\/(cnc-export|cutlist|hardware-bom)\//, "manufacturing exports"],
  [/^packages\/shared\/src\/(types\/geometry\.ts|domain\/(parts|profiles|systems|parity|inheritance|interiorComponents|materials)\/)/, "construction rules / part generation"],
  [/^apps\/web\/src\/lib\/dxf\.ts$/, "DXF"],
  [/^\.github\//, "CI / release protection"],
  [/^(\.claude\/settings[^/]*\.json|CLAUDE\.md)$/, "agent permissions"],
  [/^software-factory\/src\/(policies|budget|security)\//, "factory policies, budgets, security"],
  [/^software-factory\/(config\/policy|src\/evaluations\/.*holdout)/, "evaluation baselines / holdouts"],
  [/(^|\/)\.env($|\.)/, "environment / credentials"],
  [/(^|\/)(vercel\.json|docker-compose\.ya?ml|Dockerfile)$/, "deployment configuration"],
];

const DOC_OR_TEST = /(^docs\/|\.md$|(^|\/)__tests__\/|\.(test|spec)\.tsx?$|^software-factory\/(tests|scenarios|fixtures)\/)/;

export function protectedReason(path: string): string | null {
  const p = path.replace(/\\/g, "/").replace(/^\.\//, "");
  if (p.includes("..")) return "path traversal";
  for (const [re, why] of PROTECTED_PATHS) if (re.test(p)) return why;
  return null;
}

// ─── Command rules ──────────────────────────────────────────────────────

/** Exact command prefixes agents may run. Everything else is protected. */
const READONLY_COMMANDS = [/^git (status|diff|log|show|branch --list)( |$)/];
const LOW_RISK_COMMANDS = [
  /^npx tsc --noEmit$/,
  /^npx vitest run( [\w./@-]+)*$/,
  /^npm (test|run test|run type-check)( --workspace [\w@/-]+)?$/,
  /^npm run build --workspace @woodcraft\/(web|api|shared)$/,
  /^npx playwright test( [\w./@-]+)*$/,
  /^npm run sf -- (scan|eval|report|status)( [\w=./-]+)*$/,
];
const PROHIBITED_COMMANDS: [RegExp, string][] = [
  [/rm\s+-[a-z]*r[a-z]*f|rm\s+-[a-z]*f[a-z]*r|del\s+\/s|format\s+[a-z]:/i, "recursive delete"],
  [/prisma\s+(migrate\s+(reset|deploy)|db\s+push)|db:(reset|push|migrate:prod)/i, "database schema mutation"],
  [/drop\s+(table|database)|truncate\s+table|delete\s+from/i, "destructive SQL"],
  [/git\s+push\s+.*(--force|-f\b)|--no-verify|git\s+push\s+\S+\s+(main|master)\b/i, "history rewrite / protection bypass"],
  [/docker\.sock|--privileged|chmod\s+777|sudo\s/i, "host privilege escalation"],
  [/vercel\s+(--prod|deploy\s+--prod)|\bprod(uction)?\b.*deploy/i, "production deployment"],
  [/(curl|wget|Invoke-WebRequest)\b.*cabinetflowai\.com/i, "direct production access"],
  [/--dangerously-skip-permissions/i, "permission bypass"],
];

function classifyCommand(command: string): Classification {
  const cmd = command.trim().replace(/\s+/g, " ");
  for (const [re, why] of PROHIBITED_COMMANDS) {
    if (re.test(cmd)) return { level: RiskLevel.PROHIBITED, reasons: [`command: ${why}`] };
  }
  if (/[;&|`$<>]|\$\(/.test(cmd)) {
    return { level: RiskLevel.PROTECTED, reasons: ["command: shell chaining / substitution / redirection"] };
  }
  if (READONLY_COMMANDS.some((re) => re.test(cmd))) return { level: RiskLevel.READ_ONLY, reasons: ["command: read-only git"] };
  if (LOW_RISK_COMMANDS.some((re) => re.test(cmd))) return { level: RiskLevel.LOW, reasons: ["command: approved test/build"] };
  return { level: RiskLevel.PROTECTED, reasons: ["command: not on the approved list"] };
}

// ─── Classification ─────────────────────────────────────────────────────

export function classify(op: Operation): Classification {
  switch (op.kind) {
    case "read":
    case "analyze":
    case "report":
      return { level: RiskLevel.READ_ONLY, reasons: [op.kind] };
    case "ai-call":
      return { level: RiskLevel.READ_ONLY, reasons: ["model call (budget-gated separately)"] };
    case "research":
      return { level: RiskLevel.READ_ONLY, reasons: ["public research (gated by SF_EXTERNAL_RESEARCH_ENABLED)"] };

    case "edit": {
      const o = op as Extract<Operation, { kind: "edit" }>;
      if (!Array.isArray(o.paths) || o.paths.length === 0) {
        return { level: RiskLevel.PROTECTED, reasons: ["edit: no paths declared"] };
      }
      const reasons: string[] = [];
      let level: RiskLevel = RiskLevel.LOW;
      for (const path of o.paths) {
        const why = protectedReason(path);
        if (why) {
          reasons.push(`${path}: ${why}`);
          level = Math.max(level, RiskLevel.PROTECTED);
        } else if (DOC_OR_TEST.test(path.replace(/\\/g, "/"))) {
          reasons.push(`${path}: docs/test`);
        } else if (o.change === "style" || o.change === "copy") {
          reasons.push(`${path}: ${o.change} change`);
        } else if (o.change === "component" || o.change === "logic" || o.change === "test" || o.change === "docs") {
          reasons.push(`${path}: ${o.change} change in product code`);
          level = Math.max(level, RiskLevel.CONTROLLED);
        } else {
          reasons.push(`${path}: unknown change kind`);
          level = Math.max(level, RiskLevel.PROTECTED);
        }
      }
      return { level, reasons };
    }

    case "command":
      return classifyCommand(String((op as { command?: unknown }).command ?? ""));

    case "browser": {
      const o = op as Extract<Operation, { kind: "browser" }>;
      return o.destructive
        ? { level: RiskLevel.CONTROLLED, reasons: ["browser: destructive action in test environment"] }
        : { level: RiskLevel.LOW, reasons: ["browser: test environment (origin checked separately)"] };
    }

    case "db": {
      const o = op as Extract<Operation, { kind: "db" }>;
      if (o.target === "production") {
        return o.action === "read"
          ? { level: RiskLevel.PROTECTED, reasons: ["production database read"] }
          : { level: RiskLevel.PROHIBITED, reasons: [`production database ${o.action}`] };
      }
      return o.action === "read" || o.action === "write"
        ? { level: RiskLevel.LOW, reasons: [`disposable test database ${o.action}`] }
        : { level: RiskLevel.CONTROLLED, reasons: [`disposable test database ${o.action}`] };
    }

    case "git": {
      const o = op as Extract<Operation, { kind: "git" }>;
      switch (o.action) {
        case "branch":
        case "commit":
        case "push-branch":
          return { level: RiskLevel.LOW, reasons: [`git ${o.action} on an agent branch`] };
        case "open-pr":
          return { level: RiskLevel.CONTROLLED, reasons: ["pull request (human review)"] };
        case "merge":
          return { level: RiskLevel.PROTECTED, reasons: ["merge to main"] };
        default:
          return { level: RiskLevel.PROHIBITED, reasons: [`git ${o.action}`] };
      }
    }

    case "deploy": {
      const o = op as Extract<Operation, { kind: "deploy" }>;
      return o.target === "preview"
        ? { level: RiskLevel.CONTROLLED, reasons: ["preview deployment (no production credentials)"] }
        : { level: RiskLevel.PROTECTED, reasons: ["production deployment"] };
    }

    case "policy-change":
      // Agents may PROPOSE these (as reports); applying them is never autonomous.
      return { level: RiskLevel.PROHIBITED, reasons: [`autonomous change to ${(op as { target: string }).target}`] };

    default:
      return { level: RiskLevel.PROTECTED, reasons: [`unknown operation "${op.kind}" — protected by default`] };
  }
}

// ─── Decision ───────────────────────────────────────────────────────────

export interface Approval {
  /** Must be "human:<identity>". Agent identities are rejected. */
  approvedBy: string;
  /** The exact operation fingerprint that was approved. */
  operationFingerprint: string;
  approvedAt: string;
}

export interface DecisionContext {
  agentId: string;
  /** Highest level this agent may perform (from its definition). */
  agentMaxLevel: RiskLevel;
  /** Whether the agent is running inside an isolated workspace/branch. */
  isolatedWorkspace: boolean;
  approvals?: Approval[];
}

export interface Decision {
  allowed: boolean;
  level: RiskLevel;
  /** True when the work may proceed but its release needs human review. */
  requiresReleaseReview: boolean;
  reason: string;
}

export function fingerprint(op: Operation): string {
  const norm = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(norm) : v && typeof v === "object"
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, norm(x)]))
      : v;
  return JSON.stringify(norm(op));
}

export function decide(op: Operation, ctx: DecisionContext): Decision {
  const { level, reasons } = classify(op);
  const why = reasons.join("; ");

  if (level === RiskLevel.PROHIBITED) {
    return { allowed: false, level, requiresReleaseReview: false, reason: `prohibited: ${why}` };
  }
  // An approval never raises an agent above its own ceiling.
  if (level > ctx.agentMaxLevel) {
    return { allowed: false, level, requiresReleaseReview: false, reason: `exceeds agent ${ctx.agentId} limit (${RISK_LABEL[ctx.agentMaxLevel]}): ${why}` };
  }
  if (level >= RiskLevel.LOW && level <= RiskLevel.CONTROLLED && op.kind === "edit" && !ctx.isolatedWorkspace) {
    return { allowed: false, level, requiresReleaseReview: false, reason: "edits are only allowed inside an isolated workspace" };
  }
  if (level === RiskLevel.PROTECTED) {
    const fp = fingerprint(op);
    const approval = (ctx.approvals ?? []).find(
      (a) => a.operationFingerprint === fp && a.approvedBy.startsWith("human:") && a.approvedBy !== `human:${ctx.agentId}`,
    );
    if (!approval) {
      return { allowed: false, level, requiresReleaseReview: true, reason: `protected — needs explicit human approval: ${why}` };
    }
    return { allowed: true, level, requiresReleaseReview: true, reason: `protected — approved by ${approval.approvedBy}` };
  }
  return { allowed: true, level, requiresReleaseReview: level === RiskLevel.CONTROLLED, reason: why };
}
