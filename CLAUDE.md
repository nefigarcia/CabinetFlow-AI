# CabinetFlow AI — instructions for Claude Code

Monorepo: `apps/web` (Next.js 14 editor), `apps/api` (Next.js API routes, Prisma/MySQL),
`packages/shared` (domain logic, Zod schemas, deterministic planners — most tests live here),
`packages/db` (Prisma schema + hand-authored migrations), `services/*` (FastAPI / Node services),
`software-factory` (autonomous engineering infrastructure — never in the customer request path).

## Non-negotiable rules
- **Never show results that weren't computed.** No fake delays, no hardcoded "validated / passed /
  meets standard" messages, no "✓ saved" before the API confirmed it. Unimplemented features are
  disabled with an honest explanation. (Audit SF-001 / SF-002, `docs/software-factory/INITIAL-AUDIT.md`.)
- **Manufacturing is protected:** construction rules, dimensions, part generation, hardware, BOM,
  cutlists, DXF, CNC, boring, G-code. Recommend; don't change without explicit approval. Never turn
  general knowledge into a verified spec.
- **Production data:** the root `.env` may point at the production database. Don't run migrations,
  `db push`, seeds or scripts that write data. Migrations are hand-authored (packages/db/MIGRATIONS.md).
- **Tenancy:** every query by id must also be scoped by `orgId` from `getContext(req)`, never from the client.
- Auth, authorization, tenant isolation, billing and schema changes need explicit approval.
- Don't delete or weaken tests to make them pass.

## Commands
- Type-check: `npx tsc --noEmit` in `apps/web`, `apps/api`, `software-factory`
- Tests: `npx vitest run` in `packages/shared` (domain + web wiring tests), `apps/api`, `software-factory`
- Build: `npm run build --workspace @woodcraft/web` / `@woodcraft/api`
- Factory: `npm run sf -- status | scan | eval | report` (from `software-factory/`)
- `apps/web` has no test runner: web behaviour is tested from `packages/shared/src/**/__tests__` (see
  `web-onboarding-wiring.test.ts`, `web-truthfulness.test.ts`).
- ESLint is not configured yet (audit SF-014).

## Knowledge
Read `docs/software-factory/knowledge/` before larger changes; record lessons there (JSON front-matter).
