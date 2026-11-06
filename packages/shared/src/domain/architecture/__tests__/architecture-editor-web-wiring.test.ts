import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { canMutateDesignContent } from "../../systems/authz";

// ═══════════════════════════════════════════════════════════════════════
// Room Architecture Editor 2.0 — web wiring. apps/web has no test runner,
// so (matching the repo's existing approach) the React layer is asserted
// on source: role gating, single serialized persistence path, commit-on-
// pointer-up, Esc cancel, renderer using the shared triangulation and
// visibility math, onboarding affordance.
// ═══════════════════════════════════════════════════════════════════════

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, "../../../../../../apps/web/src");
const read = (rel: string) => readFileSync(resolve(WEB, rel), "utf8").replace(/\r\n/g, "\n");
const WS = "components/workspace";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|jsx?)$/.test(f) ? [p] : [];
  });
}

describe("authorization — architecture editing is design-content mutation", () => {
  const hook = read(`${WS}/architecture/useArchitectureEditing.ts`);

  it.each([["owner", true], ["admin", true], ["designer", true], ["viewer", false]])("%s → %s", (role, allowed) => {
    expect(canMutateDesignContent(role)).toBe(allowed);
  });

  it("canEdit uses the shared predicate; direct manipulation also needs architecture mode", () => {
    expect(hook).toMatch(/const canEdit = canMutateDesignContent\(role\);/);
    expect(hook).toMatch(/interactive: canEdit && archMode === "on"/);
    expect(hook).toMatch(/if \(room && canEdit\) commitRoomArchitecture\(/);
  });

  it("2D corner handles only render for interactive (design-role, arch-mode) sessions", () => {
    const plan = read(`${WS}/canvas/FloorPlanView.tsx`);
    expect(plan).toMatch(/\{interactive && !drawing &&\s*corners\.map/);
    expect(plan).toMatch(/if \(!interactive \|\| drawing \|\| e\.button !== 0\) return;/);
  });

  it("inspector mutating controls are hidden / disabled for viewers", () => {
    const insp = read(`${WS}/inspector/ArchitectureInspector.tsx`);
    expect(insp).toMatch(/\{canEdit && \(\s*<section>\s*<p[^>]*>Room shape/);
    expect(insp).toMatch(/disabled=\{!canEdit\}/);
    expect(insp).toContain("View only — owners, admins and designers can edit the room shape.");
  });

  it("the 3D draw tool is gated the same way", () => {
    expect(read(`${WS}/canvas/scene/DrawWallTool.tsx`)).toMatch(/const active = interactive && drawWall\.phase === "drawing" && !!room;/);
  });
});

describe("persistence — one serialized path, no racey PATCHes", () => {
  const commit = read(`${WS}/architecture/architecture-commit.ts`);

  it("single PATCH call site, full merged metadata via withRoomArchitecture", () => {
    expect(commit.match(/apiClient\.patch/g)).toHaveLength(1);
    expect(commit).toMatch(/const metadata = withRoomArchitecture\(room\.metadata, architecture\);/);
  });

  it("serializes: one request in flight, newer edits collapse to the latest", () => {
    expect(commit).toMatch(/if \(!q \|\| q\.inFlight \|\| !q\.pending\) return;/);
    expect(commit).toMatch(/q\.pending = metadata;/);
    expect(commit).toMatch(/if \(q\.pending\) void pump\(roomId\);/);
  });

  it("reverts to the last confirmed server state on failure (when nothing newer is queued)", () => {
    expect(commit).toMatch(/catch \(e: unknown\) \{[\s\S]*?if \(!q\.pending\) useEditorStore\.getState\(\)\.updateRoom\(roomId, \{ metadata: q\.confirmed \}\);/);
  });

  it("no other web code PATCHes room metadata directly", () => {
    const offenders = walk(resolve(WEB))
      .filter((f) => !f.endsWith("architecture-commit.ts"))
      .filter((f) => /apiClient\.patch[\s\S]{0,200}rooms\/[\s\S]{0,120}\{\s*metadata/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});

describe("2D plan interaction", () => {
  const plan = read(`${WS}/canvas/FloorPlanView.tsx`);
  const move = plan.slice(plan.indexOf("const onPointerMove"), plan.indexOf("const onPointerUp"));

  it("drags preview locally and never commit on pointermove", () => {
    expect(move).toMatch(/setPreview\(result\.architecture\)/);
    expect(move).not.toMatch(/commit\(/);
  });

  it("commits exactly once on pointer-up; Escape cancels before commit", () => {
    expect(plan).toMatch(/if \(dragRef\.current\) endDrag\(true\);/);
    expect(plan).toMatch(/if \(commitIt && drag\?\.moved && p\) commit\(p\);/);
    expect(plan).toMatch(/if \(e\.key === "Escape" && dragRef\.current\) \{\s*e\.preventDefault\(\);\s*endDrag\(false\);/);
  });

  it("uses the shared topology-safe helpers + snapping (no ad-hoc endpoint writes)", () => {
    expect(move).toMatch(/moveCorner\(drag\.base, drag\.cornerId, snap\.pointMm\)/);
    expect(move).toMatch(/moveWallParallelByVector\(drag\.base, drag\.wallId/);
    expect(move).toMatch(/snapPlanPoint\(raw, \{ anchors, targets \}, snapOpts\(e\)\)/);
    expect(plan).toMatch(/angleStepDeg: e\.shiftKey \? 15 : null,\s*free: e\.altKey,/);
  });

  it("opening drag only changes offsetMm (stays wall-local)", () => {
    expect(move).toMatch(/o\.id === drag\.openingId \? \{ \.\.\.o, offsetMm \} : o/);
  });

  it("connected drawing goes through the shared chain actions", () => {
    expect(plan).toMatch(/addDrawPoint\(projectId, room\.id, snap\.pointMm,/);
    const actions = read(`${WS}/architecture/draw-actions.ts`);
    expect(actions).toMatch(/addDrawChainPoint\(ui\.drawWall\.chain, pointMm, \{ closeRadiusMm \}\)/);
    expect(actions).toMatch(/if \(r\.event === "closed"\) finishDrawChain\(projectId, roomId\);/);
    expect(actions).toMatch(/if \(e\.key === "Escape"\) \{\s*e\.preventDefault\(\);\s*ui\.cancelDrawWall\(\);/);
  });
});

describe("inspector numeric editing", () => {
  const insp = read(`${WS}/inspector/ArchitectureInspector.tsx`);
  const input = insp.slice(insp.indexOf("function NumberInput"), insp.indexOf("// ── Pure state helpers"));

  it("commits once on blur / Enter — typing only updates local text", () => {
    expect(input).toMatch(/onChange=\{\(e\) => setText\(e\.target\.value\)\}/);
    expect(input).toMatch(/onBlur=\{\(\) => \{\s*setFocused\(false\);\s*commit\(\);/);
    expect(input).not.toMatch(/onChange=\{[^}]*onCommit/);
  });

  it("length / angle / endpoints use the topology-safe helpers", () => {
    expect(insp).toMatch(/setWallLength\(architecture, wall\.id, v\)/);
    expect(insp).toMatch(/setWallAngle\(architecture, wall\.id, v\)/);
    expect(insp).toMatch(/moveWallEndpoint\(architecture, wall\.id, "start"/);
  });

  it("split / delete / presets pass live wall references (no dangling ids)", () => {
    expect(insp).toMatch(/splitWall\(architecture, selectedWall\.id, offsetMm, readWallReferences\(room\.id\)\)/);
    expect(insp).toMatch(/deleteWall\(architecture, selectedWall\.id, mode, readWallReferences\(room\.id\)\)/);
    expect(insp).toMatch(/replaceWalls\(architecture, walls, readWallReferences\(room\.id\)\)/);
  });
});

describe("3D renderer", () => {
  const shell = read("components/editor/RoomShell.tsx");

  it("floor / ceiling use the shared ear-clipping triangulation", () => {
    expect(shell).toMatch(/const tris = triangulatePolygon\(polygon\);/);
    expect(shell).not.toMatch(/<shapeGeometry/);
  });

  it("wall visibility is geometric (shared helper), visualization-only, keeps the edited wall", () => {
    expect(shell).toMatch(/computeWallVisibility\(\{/);
    expect(shell).toMatch(/keepVisibleWallIds: archMode === "on" && selectedWallId \? \[selectedWallId\] : \[\]/);
    expect(shell).not.toMatch(/wall:south|wall:north|wall:east|wall:west/);
    expect(shell).not.toMatch(/apiClient|commitRoomArchitecture/);
  });

  it("the default wall visibility mode is Auto", () => {
    expect(read(`${WS}/state/use-workspace-ui.ts`)).toMatch(/wallVisibility: "auto",/);
  });
});

describe("onboarding room-setup affordance", () => {
  const guide = read("components/onboarding/EditorFirstRunGuide.tsx");
  const ws = read(`${WS}/RoomsWorkspace.tsx`);

  it("only for ?onboarding=1, legacy rectangle, no cabinets; hidden while editing architecture", () => {
    expect(guide).toMatch(/if \(!onboardingMode \|\| !roomReady \|\| cabinetCount > 0 \|\| dismissed\) return null;/);
    expect(guide).toMatch(/const showRoomStep = roomIsLegacy && !roomStepDone && !!onEditRoomShape;/);
    expect(ws).toMatch(/roomIsLegacy=\{selectedRoom \? isLegacyRoomArchitecture\(selectedRoom\) : false\}/);
    expect(ws).toMatch(/suppressed=\{architectureEditMode === "on"\}/);
  });

  it("Keep / Edit / Skip; Edit opens arch mode + 2D plan + Architecture inspector; one PII-free event", () => {
    for (const label of ["Keep rectangle", "Edit room shape", "Skip"]) expect(guide).toContain(label);
    expect(guide).toMatch(/trackMetaCustomEventOnce\("CabinetFlow_RoomShapeEditorOpened", "room-shape-editor-opened"\)/);
    expect(ws).toMatch(/setArchitectureEditMode\("on"\);\s*setActiveView\("2d"\);\s*setInspectorTab\("architecture"\);/);
  });

  it("never blocks cabinet creation or mutates the room", () => {
    expect(guide).not.toMatch(/apiClient|commitRoomArchitecture|useEditorStore/);
  });

  it("the inspector is reachable in architecture mode even before the first cabinet", () => {
    expect(ws).toMatch(/\{\(cabinets\.length > 0 \|\| architectureEditMode === "on"\) && \(/);
  });
});
