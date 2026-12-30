```json
{ "id": "DECISION-SOFTWARE-FACTORY", "kind": "decision", "title": "ADR-001: Software Factory as a separate TypeScript workspace", "confidence": "verified", "provenance": "software-factory/ (introduced 2026-12-28)", "version": 1, "tags": ["architecture", "factory", "orchestrator", "docker"], "updated": "2026-12-28" }
```
The factory is the `software-factory` npm workspace (TypeScript, same
toolchain as the monorepo), run by CLI/cron on the Hostinger VPS in Docker,
storing operational data as files in its own volume — never in the product
database and never in the customer request path. Policies, budgets and
security are enforced in code and are protected paths. Live AI is off by
default; a deterministic mock keeps everything testable without credentials.
