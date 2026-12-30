# Software Factory — architecture

The factory is an **offline engineering system** beside the product, not inside it. Nothing in
`apps/web` or `apps/api` imports it; no customer request can trigger it.

```
                         ┌──────────────────────── software-factory (npm workspace) ───────────────────────┐
 host cron / CI ──▶ cli  │ orchestrator/cycle ──▶ 1. deterministic phase (free)                            │
 (sf run|scan|eval)      │   │                     tools/static-scan ─▶ storage/work-items (backlog)        │
                         │   │                     evaluations/design ─▶ benchmarks.jsonl                    │
                         │   └──────────────▶ 2. agent phase (cadence, concurrency, issue caps)             │
                         │                         agents/runner ─▶ providers/gateway ─┬─ mock (default)     │
                         │                                                             ├─ anthropic (SDK)    │
                         │   policies/risk  ◀── every operation                        └─ openai (SDK)       │
                         │   budget/budget-manager ◀── every paid call (reserve → reconcile)                │
                         │   security/environment + redact ◀── startup + every prompt / stored record       │
                         │   storage/audit-log (hash-chained) ◀── every decision                             │
                         │   knowledge (docs/software-factory/knowledge) ──▶ agent context                   │
                         │   reporting/report ──▶ .sf-data/reports/*.md                                      │
                         └──────────────────────────────────────────────────────────────────────────────────┘
```

| Module | Responsibility |
|---|---|
| `config/env.ts` | Typed configuration; every risky switch defaults off; malformed values fail closed. |
| `security/environment.ts` | Refuses to start with application credentials present, a production test DB, or production browser origins. |
| `security/redact.ts` | Strips keys, tokens, JWTs, connection strings and emails from prompts, logs and stored data; wraps untrusted content. |
| `policies/risk.ts` | L0–L4 classification + decisions. Unknown → protected. Protected paths include the factory's own policy/budget/security code. Approvals must come from `human:*`, match the exact operation fingerprint, and never lift an agent above its ceiling. |
| `budget/` | Versioned price table; ledger with exclusive lock; worst-case reservation before a call, reconciliation after; unknown price ⇒ no paid call. |
| `providers/` | One interface; Anthropic + OpenAI adapters on official SDKs with structured JSON output and client-side validation; deterministic mock; gateway that routes roles → models from `config/models.json` (env-overridable). |
| `agents/` | 16 agent definitions (Product Director + 15 specialists) with model role, risk ceiling and cadence; runner with schema-validated output. Mock output is stored only as labelled hypotheses. |
| `tools/static-scan.ts` | Deterministic L0 rules encoding the audit (fake delays, fabricated validation, hardcoded models, silent catches, unscoped deletes, stub success). |
| `evaluations/design/` | 30 synthetic scenarios (6 holdout), deterministic evaluator with provenance-tagged rules and hard-failure override; fixture / replay / live modes, never mixed in reports. |
| `storage/` | Work-item backlog (7 queues, dedupe by fingerprint, transparent priority), hash-chained audit log, file locks. Data lives in `SF_DATA_DIR`, never in the product DB. |
| `knowledge/` | Loader for versioned, provenance-tagged knowledge entries. |
| `orchestrator/cycle.ts` | Guards → deterministic phase → agent phase → report. |

**Why files, not a database:** one operator, low write volume, trivially backed up from a Docker
volume, no new infrastructure (Part 3). The storage classes are the seam for moving to SQLite/MySQL
(a separate schema, never the product DB) if volume grows.

**Why TypeScript in the monorepo:** same toolchain, direct reuse of `@woodcraft/shared` domain code
for evaluation, one CI.
