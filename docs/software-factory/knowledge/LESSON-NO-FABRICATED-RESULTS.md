```json
{ "id": "LESSON-NO-FABRICATED-RESULTS", "kind": "lesson", "title": "Never show engineering results that were not computed", "confidence": "verified", "provenance": "docs/software-factory/INITIAL-AUDIT.md SF-001; apps/web/src/components/editor/AICopilotPanel.tsx @7e94049 L765-775", "version": 1, "tags": ["copilot", "validation", "boring", "cnc", "clearance", "truthfulness"], "updated": "2026-12-28" }
```
**What happened:** the Copilot "Design Pipeline" slept 1.8 s then claimed
clearances met KCMA A161.1 and boring patterns were CNC-ready; Measure On
claimed walls were ready to import. Nothing ran.
**Why:** placeholder UI shipped as if implemented.
**Why tests missed it:** no web tests; no rule forbade fabricated claims.
**Fix:** actions marked "Not available yet"; conflict checks point to the real
deterministic `validateRoomLayout`.
**Protection:** `packages/shared/src/domain/__tests__/web-truthfulness.test.ts`;
static rules SF-RULE-FAKE-DELAY and SF-RULE-FABRICATED-VALIDATION.
**Prevention:** unimplemented features render disabled with an explanation.
