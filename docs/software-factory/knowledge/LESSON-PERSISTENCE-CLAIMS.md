```json
{ "id": "LESSON-PERSISTENCE-CLAIMS", "kind": "lesson", "title": "Success messages must follow persisted results, not attempts", "confidence": "verified", "provenance": "docs/software-factory/INITIAL-AUDIT.md SF-002; apps/web/src/hooks/useCabinets.ts L66-78", "version": 1, "tags": ["copilot", "persistence", "cabinets", "silent-failure"], "updated": "2026-12-28" }
```
`useCabinets.create` swallows errors and returns `null`; batch callers
assumed success and showed "✓ Added N". Now `handleAddCabinets` counts saved
rows and throws `CabinetAddError(added, total)`; retry only when nothing was
saved (prevents duplicates). Open follow-up SF-017: other callers still fail
silently. Pattern to look for: `await create(` whose result is ignored.
