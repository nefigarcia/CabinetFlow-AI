import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

// ═══════════════════════════════════════════════════════════════════════
// Regression guard for audit SF-001 / SF-002 (docs/software-factory/
// INITIAL-AUDIT.md): the editor must never claim engineering results or
// persistence that did not happen. apps/web has no test runner, so — as
// with the other web wiring tests — this lives in the shared suite:
// cabinet-add-error.ts is dependency-free and tested behaviourally; the
// components are asserted on source.
// ═══════════════════════════════════════════════════════════════════════

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, "../../../../../apps/web/src");
const read = (rel: string) => readFileSync(resolve(WEB, rel), "utf8").replace(/\r\n/g, "\n");

interface AddErrorModule {
  CabinetAddError: new (added: number, total: number) => Error & { added: number; total: number };
  describeAddFailure(err: unknown, total: number): { message: string; canRetry: boolean };
}

async function loadAddError(): Promise<AddErrorModule> {
  return (await import(/* @vite-ignore */ resolve(WEB, "lib/cabinet-add-error.ts"))) as AddErrorModule;
}

describe("SF-001 — Copilot design pipeline never fabricates results", () => {
  const panel = read("components/editor/AICopilotPanel.tsx");

  it("contains no artificial 'thinking' delays", () => {
    expect(panel).not.toMatch(/new Promise\(\s*\(r\)\s*=>\s*setTimeout\(r,/);
  });

  it("contains none of the previously fabricated success claims", () => {
    for (const claim of [
      "No conflicts detected",
      "All clearances meet KCMA",
      "All boring patterns validated",
      "CNC export is clear",
      "Room walls ready to import",
    ]) {
      expect(panel).not.toContain(claim);
    }
  });

  it("marks the unimplemented pipeline actions as unavailable", () => {
    const pipeline = panel.slice(panel.indexOf("const PIPELINE"), panel.indexOf("];", panel.indexOf("const PIPELINE")));
    for (const title of ["Measure On", "Conflict Detection", "Boring Validation"]) {
      const block = pipeline.slice(pipeline.indexOf(title));
      const end = block.indexOf("\n  },");
      expect(block.slice(0, end)).toMatch(/unavailable:/);
    }
    // Real, implemented actions stay enabled.
    for (const title of ["Sketch → CAD", "DXF → 3D", "Photo → Dimensions"]) {
      const block = pipeline.slice(pipeline.indexOf(title));
      expect(block.slice(0, block.indexOf("\n  },"))).not.toMatch(/unavailable:/);
    }
  });
});

describe("SF-002 — '✓ Added N cabinets' only after every cabinet persisted", () => {
  it("CabinetAddError: partial saves forbid blind retry; total failure allows it", async () => {
    const { CabinetAddError, describeAddFailure } = await loadAddError();
    const partial = describeAddFailure(new CabinetAddError(2, 5), 5);
    expect(partial.canRetry).toBe(false);
    expect(partial.message).toContain("Added 2 of 5");
    const none = describeAddFailure(new CabinetAddError(0, 5), 5);
    expect(none.canRetry).toBe(true);
    // Unknown failures: we can't know what was saved → no blind retry.
    expect(describeAddFailure(new Error("boom"), 3).canRetry).toBe(false);
  });

  it("handleAddCabinets counts persisted cabinets and throws when any failed", () => {
    const ws = read("components/workspace/RoomsWorkspace.tsx");
    const fn = ws.slice(ws.indexOf("const handleAddCabinets"), ws.indexOf("[", ws.indexOf("    },", ws.indexOf("const handleAddCabinets"))));
    expect(fn).toMatch(/const saved = await create\(/);
    expect(fn).toMatch(/if \(saved\) added\+\+/);
    expect(fn).toMatch(/if \(added < specs\.length\) throw new CabinetAddError\(added, specs\.length\)/);
  });

  it("the Copilot shows the real outcome instead of success on failure", () => {
    const panel = read("components/editor/AICopilotPanel.tsx");
    expect(panel.match(/describeAddFailure\(/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    // Sketch card no longer silently resets to an enabled "Add" after a partial save.
    expect(panel).not.toMatch(/catch \{ setAddState\("idle"\); \}/);
  });
});
