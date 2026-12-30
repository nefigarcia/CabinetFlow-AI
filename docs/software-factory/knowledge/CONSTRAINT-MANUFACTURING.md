```json
{ "id": "CONSTRAINT-MANUFACTURING", "kind": "constraint", "title": "Manufacturing values require documented evidence", "confidence": "verified", "provenance": "human:founder (Software Factory brief Parts 4, 8, 18); packages/shared/src/domain/profiles/types.ts header", "version": 1, "tags": ["manufacturing", "cnc", "boring", "construction", "profiles", "hardware"], "updated": "2026-12-28" }
```
Construction rules, dimensions, part generation, hardware, BOM, cutlists,
DXF, CNC, boring and G-code are L3 protected. Agents may recommend, never
silently change. Organization construction profiles carry per-field
provenance (`fieldProvenance`, `verificationStatus`); only `verified` fields
are facts. Generic AI knowledge is never promoted to a verified spec.
