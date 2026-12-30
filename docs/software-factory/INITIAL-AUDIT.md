# CabinetFlow AI — Initial Software Factory Audit

| | |
|---|---|
| Date | 2026-12-28 |
| Branch | `Automated_Agents` (clean at start; HEAD `7e94049`) |
| Auditor | Claude Code (interactive session, read-only scans + targeted reads) |
| Method | Deterministic source scans (fake delays, placeholder text, empty catches, model ids, unscoped queries) followed by manual reading of every hit. Line numbers refer to `7e94049` unless marked *(current)*. |
| Not covered yet | Browser execution (no Playwright harness existed), Python services' runtime behaviour, 3D rendering quality, performance profiling, live AI behaviour. These are the first jobs for the Software Factory's QA / performance / Copilot agents. |

## Baseline (before any change)

| Check | Result |
|---|---|
| `packages/shared` vitest | 1638 / 1638 pass |
| `apps/api` vitest | 63 / 64 on one run, 64 / 64 on reruns — **flaky** (SF-012) |
| `packages/asset-cli` vitest | 44 / 44 pass |
| `apps/api` `tsc --noEmit` | 0 errors |
| `apps/web` `tsc --noEmit` | 0 errors |
| `packages/shared` `tsc --noEmit` | 3 errors, all in pre-existing test files (SF-015) |
| ESLint | not configured — `next lint` opens an interactive wizard (SF-014) |
| GitHub Actions | none (`.github/workflows` absent) |
| `CLAUDE.md`, `.claude/` config | none |
| Test files: web / api / shared / services | 0 / 6 / 111 / 0 |

## Summary

| ID | Severity | Category | Status |
|---|---|---|---|
| SF-001 | **Critical** | Hardcoded successful results · AI claims unsupported by execution | **Fixed** |
| SF-002 | **High** | Silent failure · false persistence claim | **Fixed** |
| SF-016 | **High** | Environment separation | Open — operational, needs owner action |
| SF-003 | Medium | Unverified engineering validation presented as a verdict | Open (L2/L3) |
| SF-004 | Medium | Partial failure reported as complete (CNC) | Open (L3 — protected) |
| SF-005 | Medium | Cosmetic progress implying work that didn't run | Open (L1 — eligible) |
| SF-006 | Medium | Hardcoded / obsolete model identifiers | Open (L2) |
| SF-008 | Medium | Missing automated testing / CI | Partly addressed (CI + factory added) |
| SF-011 | Medium | Missing professional capability (legacy auto-layout) | Open (L2) |
| SF-014 | Medium | Tooling — no lint configuration | Open (L1) |
| SF-017 | Medium | Silent failures in cabinet creation UI | Open (L1 — eligible) |
| SF-007 | Low | Placeholder service implementation | Open |
| SF-009 | Low | Incomplete feature (asset snapping) — honestly labelled | Backlog |
| SF-010 | Info | Disabled "coming soon" tools — honestly labelled | Backlog |
| SF-012 | Low | Flaky test | **Fixed** |
| SF-013 | Info | Tenant isolation on delete routes | Verified OK |
| SF-015 | Low | Type errors in shared test files | Open (L1) |

---

## SF-001 — Copilot "Design Pipeline" fabricated engineering results · **Critical** · Fixed

- **Category:** Hardcoded successful results; AI/engineering claims unsupported by execution; manufacturing correctness.
- **File:** `apps/web/src/components/editor/AICopilotPanel.tsx` — `PipelineCard.handleAction` L765-775, `handleFile` L749-755.
- **Evidence:**
  - L769 `await new Promise((r) => setTimeout(r, 1800));` then L771 *"No conflicts detected. All clearances meet KCMA A161.1 standards."* — no analysis of any kind ran.
  - L773 *"All boring patterns validated. CNC export is clear."* — no drilling data was read.
  - L753-754 Measure On upload: counted text lines, slept 800 ms, then claimed *"Room walls ready to import."* — nothing was imported.
- **Customer impact:** A shop could cut parts believing boring patterns and clearances were validated against a named standard. Direct manufacturing-error and liability risk; destroys trust in every other AI claim.
- **Reproduction:** Editor → AI Copilot → Design Pipeline → *Run Validation* (or *Analyze Room*) on any project, including an empty one → green success after ~1.8 s.
- **Correction (done):** The three actions are now rendered **disabled — "Not available yet"** with an honest explanation. *Conflict Detection* points to the real deterministic layout checks (`validateRoomLayout`: overlaps, runs past wall ends, cabinets outside walls, cabinets blocking openings) already shown in the Cabinet Inspector. *Boring Validation* says CabinetFlow doesn't validate drilling and to verify in CNC software. No manufacturing calculations were added (protected, L3).
- **Regression test:** `packages/shared/src/domain/__tests__/web-truthfulness.test.ts` (no artificial delays, none of the fabricated strings, unimplemented actions flagged `unavailable`, real ones still enabled).
- **Risk / complexity:** Low / S.

## SF-002 — "✓ Added N units" shown when cabinets failed to save · **High** · Fixed

- **Category:** Silent failure; inconsistent frontend/backend; false persistence claim.
- **Files:** `apps/web/src/components/workspace/RoomsWorkspace.tsx` L185-240 (`handleAddCabinets`); root cause `apps/web/src/hooks/useCabinets.ts` L66-78 (`create` catches every error, logs, returns `null`).
- **Evidence:** `handleAddCabinets` awaited `create(...)` and ignored the `null` result, so it always resolved. The Copilot then showed *"✓ Added N units to 3D"*, the sketch card *"✓ Added N cabinets"* — even if every API call failed.
- **Customer impact:** Users believe a design was saved when it wasn't; partial saves leave rooms half-built with no warning; the old "Retry" re-added the whole batch → duplicate cabinets.
- **Reproduction:** Make cabinet POST fail (offline API, viewer role, or invalid parameters) → ask the Copilot for a kitchen → green "Added" message, empty room after reload.
- **Correction (done):** `handleAddCabinets` counts persisted results and throws `CabinetAddError(added, total)` (`apps/web/src/lib/cabinet-add-error.ts`). The Copilot result card and sketch card show the true outcome (*"Added 2 of 5 cabinets; 3 could not be saved…"*). Retry is offered **only when nothing was saved**, so it can't duplicate.
- **Regression test:** same file as SF-001 (`CabinetAddError` behaviour + wiring assertions).
- **Risk / complexity:** Low / S. Follow-up: SF-017.

## SF-003 — LLM "AI Validation" renders an authoritative PASS/FAIL badge · Medium · Open

- **Files:** `apps/api/src/app/api/projects/[id]/rooms/[roomId]/cabinets/[cabinetId]/validate/route.ts` L61-150, L213; `apps/web/src/components/editor/PropertiesPanel.tsx` L499-501, L555.
- **Evidence:** `gpt-4o-mini` is asked to "validate" a cabinet (dimension ranges, 15–19 mm thickness, "missing structural parts") and its free-form verdict is stored as a `ValidationReport` and shown as a green **PASS** badge. The button *is* labelled "Validate with AI" (not hidden), but the badge reads like an engineering result. No deterministic check backs it; results are non-reproducible.
- **Impact:** Users may treat a language-model opinion as manufacturing validation.
- **Proposed correction:** Present as *"AI review (advisory)"* with findings only — no PASS badge — and keep deterministic checks as the only source of pass/fail. Prompt + UI change → **L2**; anything touching manufacturing rules → **L3**.
- **Risk / complexity:** Low / S (UI) — requires human release review.

## SF-004 — CNC export job marked `complete` on partial failure · Medium · Open (protected)

- **File:** `apps/api/src/app/api/projects/[id]/cnc-export/route.ts` L126 — `status: gcodeResult || dxfResult ? "complete" : "failed"`.
- **Impact:** If G-code generation fails but DXF succeeds (or vice-versa) the job reads *complete*.
- **Proposed correction:** `partial` status listing which artifacts failed. **L3 (CNC)** — needs explicit authorization; not changed.
- **Risk / complexity:** Medium (status consumers) / S.

## SF-005 — Copilot progress steps are timer-driven · Medium · Open (eligible L1)

- **File:** `apps/web/src/components/editor/AICopilotPanel.tsx` *(current)* `STEPS` L156-164, `setInterval` ~L1023, *"All steps complete"* ~L1395.
- **Evidence:** Seven named stages ("Detecting room type & style", "Applying construction standards", …) advance on a timer while a single API call runs, then "✓ All steps complete". The stages don't correspond to measured work.
- **Proposed correction:** Single honest "Generating design…" indicator, or stream real stages from the API. **L1** for the label change.
- **Risk / complexity:** Low / S.

## SF-006 — Hardcoded model identifiers, no configuration · Medium · Open (L2)

- **Evidence:** `gpt-4o` (`ai-copilot/route.ts` L387, `sketch-to-cad/route.ts` L73, `lib/room-design-ai.ts` L52), `gpt-image-1` (`ai-copilot` L823), `gpt-4o-mini` (`validate/route.ts` L77, L213), `gemini-1.5-pro` (`services/ai-service/app/core/config.py` L9 — a retired-generation model).
- **Impact:** Model upgrades/retirements require code changes; can't A/B or measure models; no cost tracking.
- **Proposed correction:** Read model ids from env with the current values as defaults (no behaviour change), then move product AI onto the factory's provider/registry pattern. Changing which model runs is **L2**.

## SF-007 — render-service is a stub that reports jobs as queued · Low

- **File:** `services/render-service/src/index.ts` L33-49 — returns a random `jobId` + `"queued"`; `GET /render/:jobId` always `"pending"`; both `// TODO`.
- **Impact:** None today — no caller in `apps/api` or `apps/web`. Risk if wired later as-is.
- **Proposed correction:** Return `501 Not Implemented` until real.

## SF-008 — Missing automated tests and CI · Medium · Partly addressed

- **Evidence:** 0 test files in `apps/web` (115 source files) and `services` (25); `apps/api` tests cover only account/email (91 route files); no GitHub workflows; no browser tests.
- **Addressed in this change:** `.github/workflows/ci.yml` (type-check, unit tests, builds) and the Software Factory scaffold. Playwright journeys are the next milestone (see `docs/software-factory/ROADMAP.md`).

## SF-011 — Legacy Copilot auto-layout ignores room geometry · Medium · Open (L2)

- **File:** `apps/web/src/components/workspace/RoomsWorkspace.tsx` *(current)* L216-226.
- **Evidence:** When the AI result has no positions, base cabinets are placed in one row along `posZ = 0`, wall cabinets at `posZ = 152`, islands at a fixed `posZ = 1219` — independent of walls, openings or room size.
- **Impact:** Overlaps with openings, runs past wall ends. The newer Room Design mode (shared deterministic planner) does not have this problem; the legacy path should route through it.
- **Proposed correction:** Use the shared planner for unpositioned specs. **L2** (editor behaviour).

## SF-014 — ESLint not configured · Medium · Open (L1)

`next lint` in both apps prompts for interactive setup; builds skip lint. Add `.eslintrc.json` with `next/core-web-vitals` and fix/allow-list the initial findings in a dedicated change.

## SF-016 — Local `.env` points `DATABASE_URL` at production · High · Open (owner action)

- **Evidence:** Root `.env` host is the Hostinger production MySQL; `npm run dev` therefore reads and writes production data (observed during the auth work: local login hit production tables).
- **Impact:** Any local experiment, migration mistake or automated agent run with the root `.env` touches customer data.
- **Proposed correction:** Local `.env` → disposable MySQL; production credentials only in Vercel. The Software Factory **refuses to start** if its database URL matches the production host (see `software-factory/src/security/environment.ts`) and never loads the root `.env`.

## SF-017 — Cabinet creation fails silently in other UI paths · Medium · Open (eligible L1)

- **Files:** `apps/web/src/hooks/useCabinets.ts` L66-78 (`create` returns `null`, `console.error` only); callers `components/editor/AddCabinetButton.tsx` L24-33 (closes the dialog as if it worked), `components/workspace/left/catalog/CabinetLibraryPanel.tsx` L173-183.
- **Proposed correction:** Surface an inline error / toast when `create` returns `null`; keep the dialog open.

## SF-009 / SF-010 — Honestly-labelled incomplete features · Low / Info

- `packages/shared/src/domain/sceneAssets/default-placement.ts` L120-134: wall / ceiling / countertop snapping not implemented — returns an explicit warning (correct behaviour, product gap).
- `components/workspace/canvas/CanvasToolbar.tsx` L122-128 Measure / Wireframe and `WorkspaceHeader.tsx` L53 non-implemented modes: disabled with "coming soon" (correct behaviour, product gap).

## SF-012 — Flaky Google nonce-tamper test · Low · Fixed

`apps/api/src/lib/account/__tests__/google.test.ts` L82 replaced the last signature character with `"0"`; when it already was `"0"` (≈1/16) the token was unchanged. Now always flips the character. 6/6 consecutive runs pass.

## SF-013 — Tenant isolation on DELETE routes · Verified OK

All 13 handlers that delete by bare `id` first load the row with `orgId` (or a tenancy helper such as `findCabinet(..., orgId)`) and 404 otherwise. Spot-read: materials, cabinets. GET/PATCH paths and the scene-asset definition SYSTEM/org rules were not exhaustively reviewed — assigned to the Security agent.

## SF-015 — Type errors in shared test files · Low

`polygon.test.ts:111`, `hasModel-fallback.test.ts:22`, `cabinet-type-safety.test.ts:35`. Vitest passes (no type-check in tests); `tsc` fails for the package.

---

## Not yet assessed (assigned to factory agents)

Browser journeys (auth → onboarding → editor → persistence), 3D rendering quality and performance, Copilot spatial reasoning benchmark, accessibility, GET/PATCH tenant isolation, Python service error handling, bundle size. See `ROADMAP.md`.
