import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

// Source-level wiring checks for the AI Space Planner (no HTTP harness in
// the shared package — same approach as the authorization / onboarding
// wiring suites): role guards precede DB access, the legacy cabinet
// Copilot path is intact, persistence is server-revalidated, and the
// planner never reaches into manufacturing code.

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../../../../..");
const read = (rel: string) => readFileSync(resolve(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const APPLY = "apps/api/src/app/api/projects/[id]/rooms/[roomId]/apply-design-plan/route.ts";
const COPILOT = "apps/api/src/app/api/projects/[id]/ai-copilot/route.ts";
const LOADER = "apps/api/src/lib/room-design.ts";
const GENERATE = "apps/api/src/lib/room-design-ai.ts";
const WORKSPACE = "apps/web/src/components/workspace/RoomsWorkspace.tsx";
const PANEL = "apps/web/src/components/editor/AICopilotPanel.tsx";
const RESULT = "apps/web/src/components/editor/room-design/RoomDesignResult.tsx";

describe("apply-design-plan route", () => {
  const src = read(APPLY);
  const handler = src.slice(src.indexOf("export async function POST("));
  const guard = handler.indexOf("canMutateDesignContent(role)");

  it("guards the role before any DB access or body handling", () => {
    expect(guard).toBeGreaterThan(0);
    for (const later of ["req.json()", "loadRoomDesignInputs(", "persistRoomDesignWritePlan(", "prisma"]) {
      expect(handler.indexOf(later), later).toBeGreaterThan(guard);
    }
    expect(src).toMatch(/return apiError\(FORBIDDEN_MESSAGE_ASSIGN, 403, FORBIDDEN_CODE\)/);
  });

  it("tenancy + fresh server data: room loaded by (roomId, projectId, orgId)", () => {
    expect(src).toMatch(/projectId: params\.id,\s+roomId: params\.roomId/);
    expect(src).toMatch(/if \(!inputs\) return apiError\("Room not found", 404\)/);
    const loader = read(LOADER);
    expect(loader).toMatch(/where: \{ id: input\.roomId, projectId: input\.projectId, orgId \}/);
  });

  it("re-validates the complete plan, then gates parameters, then writes in one transaction", () => {
    const parse = src.indexOf("parseRoomDesignPlan(");
    const prep = src.indexOf("prepareRoomDesignApply(");
    const gate = src.indexOf("gateCabinetParametersWrite(");
    const persist = src.indexOf("persistRoomDesignWritePlan(");
    const cad = src.indexOf("cadService");
    expect(parse).toBeGreaterThan(0);
    expect(prep).toBeGreaterThan(parse);
    expect(gate).toBeGreaterThan(prep);
    expect(persist).toBeGreaterThan(gate);
    // External cad-service call happens AFTER the transaction.
    expect(src.search(/cadService\s*\.computeGeometry/)).toBeGreaterThan(persist);
    expect(cad).toBeGreaterThan(0);
  });

  it("never trusts a browser catalog and never deletes or updates existing content", () => {
    expect(src).not.toMatch(/body\.catalog|body\.context/);
    expect(src).not.toMatch(/\.delete\(|\.deleteMany\(|\.update\(|\.updateMany\(/);
  });

  it("reports transaction failure explicitly", () => {
    expect(src).toMatch(/No changes were saved\./);
    expect(src).toMatch(/"APPLY_FAILED"/);
  });
});

describe("server asset catalog", () => {
  const loader = read(LOADER);
  it("loads SceneAssetDefinitions in ONE query scoped to SYSTEM + own org", () => {
    expect(loader.match(/sceneAssetDefinition\.findMany/g)).toHaveLength(1);
    expect(loader).not.toMatch(/sceneAssetDefinition\.findUnique|sceneAssetDefinition\.findFirst/);
    expect(loader).toMatch(/OR: \[\{ scope: "system" \}, \{ scope: "org", orgId \}\]/);
  });

  it("logs no prompt text or ids", () => {
    const gen = read(GENERATE);
    for (const s of [loader, gen]) {
      expect(s).not.toMatch(/logRoomDesign\([^)]*prompt/);
      expect(s).not.toMatch(/console\.(log|info)\([^)]*prompt/);
    }
  });
});

describe("AI Copilot route", () => {
  const src = read(COPILOT);
  it("room_design mode is additive: guarded, branched before the legacy model call", () => {
    const guard = src.indexOf("canMutateDesignContent(role)");
    const branch = src.indexOf('body.mode === "room_design"');
    const legacy = src.indexOf("generate_room_design");
    expect(guard).toBeGreaterThan(0);
    expect(branch).toBeGreaterThan(guard);
    expect(legacy).toBeGreaterThan(branch);
  });

  it("legacy cabinet path still repairs + compiles deterministic geometry and renders the image", () => {
    expect(src).toMatch(/repairLayout\(cabinets as CabinetSpecInput\[\]\)/);
    expect(src).toMatch(/compileGeometry\(\s+repairedCabinets,/);
    expect(src).toMatch(/client\.images\.generate/);
    expect(src).toMatch(/wallSide: \{ type: "string", enum: \["back","left","right","island","none"\] \}/);
  });

  it("room design generation persists nothing and makes one model call", () => {
    const gen = read(GENERATE);
    expect(gen).not.toMatch(/\.create\(\{\s*data/);
    expect(gen.match(/chat\.completions\.create/g)).toHaveLength(1);
    expect(gen).not.toMatch(/images\.generate/);
  });
});

describe("web wiring", () => {
  const ws = read(WORKSPACE);
  const panel = read(PANEL);
  const result = read(RESULT);

  it("legacy handleAddCabinets fallback is unchanged (perimeter row for legacy responses)", () => {
    expect(ws).toMatch(/let perimeterX = 0;/);
    expect(ws).toMatch(/onAddCabinets=\{handleAddCabinets\}/);
  });

  it("Apply goes through the server orchestration endpoint and keeps first-cabinet activation", () => {
    expect(ws).toMatch(/\/apply-design-plan`, \{ plan \}/);
    expect(ws).toMatch(/if \(wasEmpty && res\.cabinets\.length > 0\) trackFirstCabinetActivation\(\)/);
    expect(ws).toMatch(/trackMetaCustomEvent\("CabinetFlow_RoomDesignApplied"\);/);
    expect(ws).toMatch(/onApplyRoomDesign=\{handleApplyRoomDesign\}/);
  });

  it("room design results are previewed, never auto-added", () => {
    const roomBranch = panel.slice(panel.indexOf('if (sendMode === "room")'), panel.indexOf("    try {\n      const result = await apiClient.post<CopilotResult>"));
    expect(roomBranch).toMatch(/mode: "room_design"/);
    expect(roomBranch).not.toMatch(/onAddCabinets|onApplyRoomDesign/);
    expect(result).not.toMatch(/apiClient/);
  });

  it("explicit modes with Room Design default and the room-first empty state", () => {
    expect(panel).toContain("Room Design");
    expect(panel).toContain("Cabinet Only");
    expect(panel).toContain("Describe the room you want to design.");
    for (const label of [
      "Modern kitchen with an island and dining area",
      "Living room with built-in TV wall and seating",
      "Laundry room with cabinets, washer, dryer and storage",
    ]) {
      expect(panel).toContain(label);
    }
    expect(panel).toMatch(/useState<CopilotMode>\("room"\)/);
  });

  it("the UI states the preserve-existing limitation and does not claim code compliance", () => {
    expect(result).toMatch(/existing cabinets and assets are kept, nothing is removed/);
    expect(result).toMatch(/not a building-code or manufacturing check/);
  });

  it("the analytics event is declared", () => {
    expect(read("apps/web/src/lib/analytics.ts")).toContain('"CabinetFlow_RoomDesignApplied"');
  });
});

describe("manufacturing boundary", () => {
  const dir = resolve(HERE, "..");
  const sources = readdirSync(dir)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => readFileSync(resolve(dir, f), "utf8"));

  it("the planner never imports the geometry compiler, parts, CNC, BOM or cutlist code", () => {
    for (const s of sources) {
      expect(s).not.toMatch(/types\/geometry|compileUnit|compileGeometry|cutlist|hardware-bom|cnc|syncParts/i);
    }
  });
});
