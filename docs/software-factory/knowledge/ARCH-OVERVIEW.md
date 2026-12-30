```json
{ "id": "ARCH-OVERVIEW", "kind": "architecture", "title": "Monorepo architecture (as audited 2026-12-28)", "confidence": "verified", "provenance": "repository inspection @7e94049", "version": 1, "tags": ["architecture", "nextjs", "prisma", "shared", "services", "copilot", "room-design"], "updated": "2026-12-28" }
```
npm workspaces + Turborepo. `apps/web` Next.js 14 (Zustand, Tailwind, R3F
editor, RoomsWorkspace). `apps/api` Next.js route handlers (91 routes),
Edge middleware JWT auth with x-user/x-org headers, org-scoped Prisma queries.
`packages/shared` holds the domain: Zod schemas, deterministic room-design
planner (Room Design mode), layout validation (`validateRoomLayout`),
onboarding status, auth schemas. `packages/db` Prisma/MySQL with hand-authored
migrations (see packages/db/MIGRATIONS.md). Python FastAPI cad/ai services,
TS cnc/collab/render services (render is a stub). Two Vercel projects
(web, api); production DB on Hostinger. Phase 3.1b (architecture editor) paused.
