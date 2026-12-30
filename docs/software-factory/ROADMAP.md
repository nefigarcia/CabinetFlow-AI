# Software Factory — roadmap

Status as of 2026-12-28. Each milestone ships behind the existing switches and is tested offline first.

## M1 — Foundation ✅ (this change)
Audit + fixes for the critical findings (SF-001, SF-002); policy engine; budget manager; provider
gateway (Anthropic, OpenAI, mock); 16 agent definitions; static truthfulness scanner; design
benchmark lab (30 scenarios, evaluator, fixture/replay modes); backlog, knowledge base, audit log;
orchestrator + CLI + reports; CI and scheduled offline assessment; Claude Code permissions and
subagents; Docker setup for the VPS.

## M2 — Isolated test environment + browser intelligence (Parts 9–11)
- Disposable MySQL (docker) seeded with synthetic orgs/projects/rooms/cabinets/assets; app pointed at it.
- Playwright: deterministic customer journeys (auth, onboarding, projects, rooms, cabinets, systems,
  assets, Copilot) — unsupported steps reported as product gaps, never skipped.
- Evidence collection: screenshots, traces, console, failed requests, sanitized state.
- Visual checks at 1366×768 → 2560×1440, fixed cameras for 3D views, DOM/bounding-box assertions.
- Live design benchmark via the product's Room Design API in the test env (replay recordings saved).
- Enables the QA, UX, graphics and performance agents (currently skipped).

## M3 — Autonomous repair loop (Part 17)
Software-engineer agent runs headless Claude Code (or the Claude Agent SDK) in a per-task git
worktree inside an ephemeral container: failing test first → minimal fix → tests → independent
review by a different model/provider → draft PR. Max 3 attempts, then blocker recorded. L1/L2 only;
L3 needs `sf approve`. No auto-merge.

## M4 — Engineering Command Center (Part 16)
Local-only dashboard over `SF_DATA_DIR`: backlog, agents, costs, benchmark trends, controls
(pause agent, budgets, emergency stop). Every number labelled fixture / mock / live / unavailable.

## M5 — Product observability (Part 15)
Typed event schema + provider abstraction (PostHog / Sentry evaluated), correlation ids, release
tags, WebGL/AI-latency monitoring; reuse the existing server-side `product_events`. QA traffic
tagged and excluded; never sent to Meta.

## M6 — Competitive intelligence & innovation (Parts 13–14)
`SF_EXTERNAL_RESEARCH_ENABLED` research workflow filling `research/COMPETITIVE-MATRIX.md` with
sourced, dated findings; innovation proposals scored by the existing priority model.

## Open audit items for agents
SF-003 (AI validation badge), SF-004 (CNC partial status — L3), SF-005 (timer progress), SF-006
(model config), SF-011 (legacy auto-layout), SF-014 (ESLint), SF-015, SF-016 (local DB → disposable),
SF-017 (silent cabinet-create failures).
