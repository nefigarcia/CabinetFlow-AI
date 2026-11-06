import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  EMPTY_DRAW_CHAIN,
  LEGACY_WALL_IDS,
  MIN_WALL_LENGTH_MM,
  addDrawChainPoint,
  collectWallReferences,
  commitDrawChain,
  computeWallVisibility,
  deleteWall,
  deriveDefaultRoomArchitecture,
  drawChainToWalls,
  extractFloorPolygon,
  generateRoomShapePreset,
  getRoomArchitecture,
  getWallAngleDeg,
  getWallLengthMm,
  isArchitectureClosed,
  isLegacyRoomArchitecture,
  isWallOccludingView,
  listCorners,
  lostOpeningCount,
  moveCorner,
  moveWallEnd,
  moveWallParallel,
  moveWallParallelByVector,
  pointInPolygon,
  polygonSignedArea2,
  replaceWalls,
  setWallAngle,
  setWallLength,
  snapPlanPoint,
  splitWall,
  triangulatePolygon,
  triangulatePolygonFan,
  trianglesArea,
  validateArchitecture,
  validateArchitectureTopology,
  withRoomArchitecture,
  type DrawChain,
  type RoomArchitecture,
  type Vec2Mm,
  type WallDefinition,
  type WallReference,
} from "..";

// ═══════════════════════════════════════════════════════════════════════
// Room Architecture Editor 2.0 — topology-safe editing, drawing, snapping,
// presets, split/delete safety, triangulation, wall visibility, legacy.
// All pure; the web editor is a thin layer over these.
// ═══════════════════════════════════════════════════════════════════════

const SIZE = { widthMm: 4000, depthMm: 3000, heightMm: 2400, thicknessMm: 50 };
const rect = (): RoomArchitecture => deriveDefaultRoomArchitecture({ width: 4000, height: 2400, depth: 3000 });
const preset = (p: "rectangle" | "l-shape" | "u-shape"): RoomArchitecture => ({
  schemaVersion: "1.0",
  walls: generateRoomShapePreset(p, SIZE),
});
const wall = (a: RoomArchitecture, id: string) => a.walls.find((w) => w.id === id)!;
const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  if (!r.ok) throw new Error(`expected ok, got ${JSON.stringify(r)}`);
  return r as Extract<T, { ok: true }>;
};
const topologyCodes = (a: RoomArchitecture) => validateArchitectureTopology(a).map((i) => i.code);
const absArea = (a: RoomArchitecture) => Math.abs(polygonSignedArea2(extractFloorPolygon(a)!)) / 2;

// ─── Topology ─────────────────────────────────────────────────────────

describe("logical corners", () => {
  it("a closed rectangle has 4 connected corners, each owning two endpoints", () => {
    const corners = listCorners(rect());
    expect(corners).toHaveLength(4);
    expect(corners.every((c) => c.connected && c.refs.length === 2)).toBe(true);
    expect(corners[0]!.id).toBe("corner:wall:south:end");
    expect(corners[0]!.refs).toEqual([
      { wallId: "wall:south", endpoint: "end" },
      { wallId: "wall:east", endpoint: "start" },
    ]);
  });

  it("endpoints within 1 mm count as connected; farther apart are NOT guessed", () => {
    const a = rect();
    const near = { ...a, walls: a.walls.map((w) => (w.id === "wall:east" ? { ...w, startMm: { x: 4000.6, z: 0 } } : w)) };
    expect(listCorners(near).filter((c) => c.connected)).toHaveLength(4);

    const gap = { ...a, walls: a.walls.map((w) => (w.id === "wall:east" ? { ...w, startMm: { x: 4005, z: 0 } } : w)) };
    const corners = listCorners(gap);
    expect(corners.filter((c) => c.connected)).toHaveLength(3);
    expect(corners.find((c) => c.id === "corner:wall:south:end")!.refs).toEqual([{ wallId: "wall:south", endpoint: "end" }]);
    expect(corners.find((c) => c.id === "corner:wall:east:start")).toBeDefined();
    expect(isArchitectureClosed(gap)).toBe(false);
  });
});

describe("moveCorner — shared corner edits never open a gap", () => {
  it("moving a shared corner updates BOTH walls exactly", () => {
    const r = ok(moveCorner(rect(), "corner:wall:south:end", { x: 4300, z: -200 }));
    expect(wall(r.architecture, "wall:south").endMm).toEqual({ x: 4300, z: -200 });
    expect(wall(r.architecture, "wall:east").startMm).toEqual({ x: 4300, z: -200 });
    expect(isArchitectureClosed(r.architecture)).toBe(true);
    expect(topologyCodes(r.architecture)).not.toContain("ROOM_FOOTPRINT_NOT_CLOSED");
  });

  it("an unconnected endpoint moves alone (no guessed connection)", () => {
    const a = rect();
    const gap = { ...a, walls: a.walls.map((w) => (w.id === "wall:east" ? { ...w, startMm: { x: 4005, z: 0 } } : w)) };
    const r = ok(moveWallEnd(gap, "wall:south", { x: 3900, z: 0 }));
    expect(wall(r.architecture, "wall:south").endMm).toEqual({ x: 3900, z: 0 });
    expect(wall(r.architecture, "wall:east").startMm).toEqual({ x: 4005, z: 0 });
  });

  it.each(["rectangle", "l-shape", "u-shape"] as const)("%s stays closed through every corner drag", (p) => {
    let a = preset(p);
    for (const [i, c] of listCorners(a).entries()) {
      a = ok(moveCorner(a, c.id, { x: c.pointMm.x + 37 * (i + 1), z: c.pointMm.z - 23 * (i + 1) })).architecture;
      expect(isArchitectureClosed(a)).toBe(true);
    }
    expect(topologyCodes(a)).not.toContain("ROOM_FOOTPRINT_NOT_CLOSED");
    expect(a.walls.map((w) => w.id)).toEqual(preset(p).walls.map((w) => w.id)); // ids stable
  });

  it("refuses an edit that collapses a wall", () => {
    const r = moveCorner(rect(), "corner:wall:south:end", { x: 0, z: 2 });
    expect(r).toMatchObject({ ok: false, code: "WALL_TOO_SHORT", details: ["wall:south"] });
  });

  it("does not mutate its input", () => {
    const a = rect();
    const snapshot = JSON.stringify(a);
    moveCorner(a, "corner:wall:south:end", { x: 9000, z: 9000 });
    expect(JSON.stringify(a)).toBe(snapshot);
  });
});

// ─── Wall move / length / angle ──────────────────────────────────────

describe("moveWallParallel", () => {
  it("translation preserves length + angle; connected neighbours follow; room stays closed", () => {
    const a = rect();
    const r = ok(moveWallParallel(a, "wall:south", 200)); // +inward normal = +Z
    const s = wall(r.architecture, "wall:south");
    expect(s.startMm).toEqual({ x: 0, z: 200 });
    expect(s.endMm).toEqual({ x: 4000, z: 200 });
    expect(getWallLengthMm(s)).toBeCloseTo(4000);
    expect(getWallAngleDeg(s)).toBeCloseTo(0);
    expect(wall(r.architecture, "wall:west").endMm).toEqual({ x: 0, z: 200 });
    expect(wall(r.architecture, "wall:east").startMm).toEqual({ x: 4000, z: 200 });
    expect(isArchitectureClosed(r.architecture)).toBe(true);
  });

  it("drag vectors only use the normal component (never slides / rotates the wall)", () => {
    const r = ok(moveWallParallelByVector(rect(), "wall:south", { x: 999, z: -150 }));
    expect(wall(r.architecture, "wall:south").startMm).toEqual({ x: 0, z: -150 });
    expect(wall(r.architecture, "wall:south").endMm).toEqual({ x: 4000, z: -150 });
  });

  it("keeps wall-local openings (offsets unchanged)", () => {
    const a = rect();
    const withDoor = { ...a, walls: a.walls.map((w) => (w.id === "wall:south" ? { ...w, openings: [{ id: "d1", type: "door" as const, offsetMm: 500, widthMm: 900, heightMm: 2100 }] } : w)) };
    const r = ok(moveWallParallel(withDoor, "wall:south", 300));
    expect(wall(r.architecture, "wall:south").openings).toEqual(wall(withDoor, "wall:south").openings);
  });
});

describe("exact length / angle editing (anchor = START)", () => {
  it("length moves the end along the current direction; next wall start follows", () => {
    const r = ok(setWallLength(rect(), "wall:south", 5000));
    expect(wall(r.architecture, "wall:south").startMm).toEqual({ x: 0, z: 0 });
    expect(wall(r.architecture, "wall:south").endMm).toEqual({ x: 5000, z: 0 });
    expect(wall(r.architecture, "wall:east").startMm).toEqual({ x: 5000, z: 0 });
    expect(isArchitectureClosed(r.architecture)).toBe(true);
  });

  it("angle rotates the end around the start and preserves length", () => {
    const r = ok(setWallAngle(rect(), "wall:south", 30));
    const s = wall(r.architecture, "wall:south");
    expect(s.startMm).toEqual({ x: 0, z: 0 });
    expect(getWallLengthMm(s)).toBeCloseTo(4000, 6);
    expect(getWallAngleDeg(s)).toBeCloseTo(30, 6);
    expect(wall(r.architecture, "wall:east").startMm.x).toBeCloseTo(s.endMm.x, 9);
  });

  it("angle is reported in [0, 360)", () => {
    const a = rect();
    expect(getWallAngleDeg(wall(a, "wall:south"))).toBe(0);
    expect(getWallAngleDeg(wall(a, "wall:east"))).toBeCloseTo(90);
    expect(getWallAngleDeg(wall(a, "wall:north"))).toBeCloseTo(180);
    expect(getWallAngleDeg(wall(a, "wall:west"))).toBeCloseTo(270);
  });

  it("rejects too-short / non-finite values", () => {
    expect(setWallLength(rect(), "wall:south", 3)).toMatchObject({ ok: false, code: "WALL_TOO_SHORT" });
    expect(setWallLength(rect(), "wall:south", Number.NaN)).toMatchObject({ ok: false, code: "INVALID_VALUE" });
    expect(setWallAngle(rect(), "nope", 10)).toMatchObject({ ok: false, code: "UNKNOWN_WALL" });
  });
});

// ─── Drawing ──────────────────────────────────────────────────────────

function drawChain(points: Vec2Mm[], closeRadiusMm = 100): DrawChain {
  let c = EMPTY_DRAW_CHAIN;
  for (const p of points) c = addDrawChainPoint(c, p, { closeRadiusMm }).chain;
  return c;
}

describe("connected chain drawing", () => {
  it("events: started → added → closed", () => {
    let c = EMPTY_DRAW_CHAIN;
    const events: string[] = [];
    for (const p of [{ x: 0, z: 0 }, { x: 3000, z: 0 }, { x: 3000, z: 2000 }, { x: 0, z: 2000 }, { x: 20, z: -15 }]) {
      const r = addDrawChainPoint(c, p, { closeRadiusMm: 100 });
      c = r.chain;
      events.push(r.event);
    }
    expect(events).toEqual(["started", "added", "added", "added", "closed"]);
    expect(c.closed).toBe(true);
  });

  it("chain walls connect exactly; closing snaps EXACTLY to the first point", () => {
    const c = drawChain([{ x: 0, z: 0 }, { x: 3000, z: 0 }, { x: 3000, z: 2000 }, { x: 0, z: 2000 }, { x: 31, z: 12 }]);
    const walls = drawChainToWalls(c, { heightMm: 2400, thicknessMm: 50 });
    expect(walls).toHaveLength(4);
    for (let i = 0; i < walls.length; i++) {
      expect(walls[i]!.endMm).toEqual(walls[(i + 1) % walls.length]!.startMm);
    }
    expect(walls[3]!.endMm).toEqual({ x: 0, z: 0 });
    expect(isArchitectureClosed({ schemaVersion: "1.0", walls })).toBe(true);
  });

  it("never creates a zero-length wall (duplicate clicks ignored)", () => {
    let c = drawChain([{ x: 0, z: 0 }, { x: 1000, z: 0 }]);
    const r = addDrawChainPoint(c, { x: 1002, z: 1 }, { closeRadiusMm: 100 });
    expect(r.event).toBe("ignored");
    c = r.chain;
    const walls = drawChainToWalls(c, { heightMm: 2400, thicknessMm: 50 });
    expect(walls.every((w) => getWallLengthMm(w) >= MIN_WALL_LENGTH_MM)).toBe(true);
    expect(validateArchitecture({ schemaVersion: "1.0", walls }).map((i) => i.code)).not.toContain("WALL_ZERO_LENGTH");
  });

  it("a 2-point chain cannot 'close' back onto its start", () => {
    const c = drawChain([{ x: 0, z: 0 }, { x: 1000, z: 0 }]);
    expect(addDrawChainPoint(c, { x: 1, z: 1 }, { closeRadiusMm: 100 }).event).toBe("ignored");
  });

  it("cancel (discarding the chain) leaves the architecture unchanged", () => {
    const a = rect();
    const snapshot = JSON.stringify(a);
    drawChain([{ x: 100, z: 100 }, { x: 900, z: 100 }, { x: 900, z: 900 }]);
    expect(JSON.stringify(a)).toBe(snapshot);
  });

  it("append keeps existing walls; outline replaces them, normalises CW → CCW, and never reuses ids", () => {
    const a = rect();
    const cw = drawChain([{ x: 0, z: 0 }, { x: 0, z: 2000 }, { x: 3000, z: 2000 }, { x: 3000, z: 0 }, { x: 5, z: 5 }]);
    const app = ok(commitDrawChain(a, drawChain([{ x: 0, z: 0 }, { x: 0, z: -500 }]), "append", { heightMm: 2400, thicknessMm: 50 }));
    expect(app.architecture.walls).toHaveLength(5);
    expect(app.architecture.walls.slice(0, 4)).toEqual(a.walls);

    const out = ok(commitDrawChain(a, cw, "outline", { heightMm: 2400, thicknessMm: 50 }));
    expect(out.architecture.walls).toHaveLength(4);
    expect(polygonSignedArea2(extractFloorPolygon(out.architecture)!)).toBeGreaterThan(0);
    expect(topologyCodes(out.architecture)).toEqual([]);
    const oldIds = new Set(a.walls.map((w) => w.id));
    expect(out.architecture.walls.some((w) => oldIds.has(w.id))).toBe(false);
  });

  it("outline is refused when a removed wall is still referenced", () => {
    const refs: WallReference[] = [{ kind: "cabinet", id: "c1", label: "Base", wallId: "wall:south", spanMm: { startMm: 0, endMm: 600 } }];
    const c = drawChain([{ x: 0, z: 0 }, { x: 2000, z: 0 }, { x: 2000, z: 2000 }, { x: 0, z: 0 }]);
    expect(commitDrawChain(rect(), c, "outline", { heightMm: 2400, thicknessMm: 50 }, refs)).toMatchObject({
      ok: false,
      code: "WALL_REFERENCED",
      details: ["c1"],
    });
  });

  it("empty chain can't be committed", () => {
    expect(commitDrawChain(rect(), drawChain([{ x: 0, z: 0 }]), "append", { heightMm: 1, thicknessMm: 1 })).toMatchObject({
      ok: false,
      code: "EMPTY_CHAIN",
    });
  });
});

// ─── Snapping ─────────────────────────────────────────────────────────

describe("snapPlanPoint", () => {
  const opts = { endpointRadiusMm: 80, axisSnapMm: 60 };
  const anchor = { x: 1000, z: 1000 };

  it("horizontal: Z locks to the anchor", () => {
    const r = snapPlanPoint({ x: 3000, z: 1040 }, { anchors: [anchor] }, opts);
    expect(r.pointMm).toEqual({ x: 3000, z: 1000 });
    expect(r.guides).toEqual([{ kind: "axis", axis: "z", throughMm: anchor }]);
  });

  it("vertical: X locks to the anchor", () => {
    expect(snapPlanPoint({ x: 955, z: 2500 }, { anchors: [anchor] }, opts).pointMm).toEqual({ x: 1000, z: 2500 });
  });

  it("X and Z snap independently to different anchors (square corners)", () => {
    const r = snapPlanPoint({ x: 3020, z: 2985 }, { anchors: [{ x: 3000, z: 0 }, { x: 0, z: 3000 }] }, opts);
    expect(r.pointMm).toEqual({ x: 3000, z: 3000 });
  });

  it("endpoint snapping wins over axis snapping", () => {
    const r = snapPlanPoint({ x: 2030, z: 1020 }, { anchors: [anchor], targets: [{ x: 2000, z: 1000 }] }, opts);
    expect(r.pointMm).toEqual({ x: 2000, z: 1000 });
    expect(r.guides[0]!.kind).toBe("endpoint");
  });

  it("angle step (Shift): 45° preserves length", () => {
    const r = snapPlanPoint({ x: 2000, z: 1900 }, { anchors: [anchor] }, { ...opts, angleStepDeg: 45 });
    const d = Math.hypot(1000, 900);
    expect(r.pointMm.x - anchor.x).toBeCloseTo(d * Math.SQRT1_2, 6);
    expect(r.pointMm.z - anchor.z).toBeCloseTo(d * Math.SQRT1_2, 6);
    expect(r.guides[0]).toMatchObject({ kind: "angle", angleDeg: 45 });
  });

  it("angle step 15° / 90°", () => {
    const r15 = snapPlanPoint({ x: 1000 + 1000 * Math.cos(0.27), z: 1000 + 1000 * Math.sin(0.27) }, { anchors: [anchor] }, { ...opts, angleStepDeg: 15 });
    expect((Math.atan2(r15.pointMm.z - 1000, r15.pointMm.x - 1000) * 180) / Math.PI).toBeCloseTo(15, 6);
    const r90 = snapPlanPoint({ x: 1100, z: 2000 }, { anchors: [anchor] }, { ...opts, angleStepDeg: 90 });
    expect(r90.pointMm.x).toBe(1000);
  });

  it("free mode (Alt) never snaps", () => {
    expect(snapPlanPoint({ x: 1001, z: 1002 }, { anchors: [anchor], targets: [anchor] }, { ...opts, free: true }).pointMm).toEqual({ x: 1001, z: 1002 });
  });
});

// ─── Split ────────────────────────────────────────────────────────────

describe("splitWall", () => {
  const door = (offsetMm: number) => ({ id: `d${offsetMm}`, type: "door" as const, offsetMm, widthMm: 900, heightMm: 2100 });
  const withOpenings = (...ops: ReturnType<typeof door>[]) => {
    const a = rect();
    return { ...a, walls: a.walls.map((w) => (w.id === "wall:south" ? { ...w, openings: ops } : w)) };
  };

  it("normal split: A keeps the id, B is new; topology closed; height/thickness preserved", () => {
    const r = ok(splitWall(rect(), "wall:south", 1500));
    const ids = r.architecture.walls.map((w) => w.id);
    expect(ids).toEqual(["wall:south", "wall:custom:1", "wall:east", "wall:north", "wall:west"]);
    const a = wall(r.architecture, "wall:south");
    const b = wall(r.architecture, "wall:custom:1");
    expect(a.endMm).toEqual({ x: 1500, z: 0 });
    expect(b.startMm).toEqual({ x: 1500, z: 0 });
    expect(b.endMm).toEqual({ x: 4000, z: 0 });
    expect([b.heightMm, b.thicknessMm]).toEqual([2400, 50]);
    expect(isArchitectureClosed(r.architecture)).toBe(true);
  });

  it("openings before → A; after → B with offset − split", () => {
    const r = ok(splitWall(withOpenings(door(100), door(2500)), "wall:south", 1500));
    expect(wall(r.architecture, "wall:south").openings.map((o) => o.id)).toEqual(["d100"]);
    expect(wall(r.architecture, "wall:custom:1").openings).toEqual([{ ...door(2500), offsetMm: 1000 }]);
  });

  it("an opening crossing the split blocks it", () => {
    expect(splitWall(withOpenings(door(1200)), "wall:south", 1500)).toMatchObject({
      ok: false,
      code: "SPLIT_CROSSES_OPENING",
      details: ["d1200"],
    });
  });

  it("cabinets: fully before → allowed (stays on A); after or across → blocked; scene assets always block", () => {
    const before: WallReference = { kind: "cabinet", id: "c1", label: "c", wallId: "wall:south", spanMm: { startMm: 0, endMm: 600 } };
    const across: WallReference = { kind: "cabinet", id: "c2", label: "c", wallId: "wall:south", spanMm: { startMm: 1200, endMm: 1800 } };
    const after: WallReference = { kind: "cabinet", id: "c3", label: "c", wallId: "wall:south", spanMm: { startMm: 2000, endMm: 2600 } };
    const asset: WallReference = { kind: "sceneAsset", id: "a1", label: "a", wallId: "wall:south" };
    const other: WallReference = { kind: "sceneAsset", id: "a2", label: "a", wallId: "wall:east" };
    expect(splitWall(rect(), "wall:south", 1500, [before, other]).ok).toBe(true);
    expect(splitWall(rect(), "wall:south", 1500, [across])).toMatchObject({ ok: false, code: "WALL_REFERENCED", details: ["c2"] });
    expect(splitWall(rect(), "wall:south", 1500, [after])).toMatchObject({ ok: false, code: "WALL_REFERENCED", details: ["c3"] });
    expect(splitWall(rect(), "wall:south", 1500, [asset])).toMatchObject({ ok: false, code: "WALL_REFERENCED", details: ["a1"] });
  });

  it("out-of-range split points are refused", () => {
    expect(splitWall(rect(), "wall:south", 5)).toMatchObject({ ok: false, code: "SPLIT_OUT_OF_RANGE" });
    expect(splitWall(rect(), "wall:south", 3995)).toMatchObject({ ok: false, code: "SPLIT_OUT_OF_RANGE" });
  });
});

// ─── Delete ───────────────────────────────────────────────────────────

describe("deleteWall", () => {
  // Rectangle with a 45° chamfer across the (4000,0) corner.
  const chamfered = (): RoomArchitecture => {
    const pts = [{ x: 0, z: 0 }, { x: 3000, z: 0 }, { x: 4000, z: 1000 }, { x: 4000, z: 3000 }, { x: 0, z: 3000 }];
    return {
      schemaVersion: "1.0",
      walls: pts.map((p, i) => ({
        id: `w${i}`,
        startMm: p,
        endMm: pts[(i + 1) % pts.length]!,
        heightMm: 2400,
        thicknessMm: 50,
        openings: [],
      })),
    };
  };

  it("reconnect extends the neighbours to their intersection (room stays closed)", () => {
    const r = ok(deleteWall(chamfered(), "w1", "reconnect"));
    expect(r.architecture.walls.map((w) => w.id)).toEqual(["w0", "w2", "w3", "w4"]);
    expect(wall(r.architecture, "w0").endMm.x).toBeCloseTo(4000, 9);
    expect(wall(r.architecture, "w0").endMm.z).toBeCloseTo(0, 9);
    expect(wall(r.architecture, "w2").startMm.x).toBeCloseTo(4000, 9);
    expect(isArchitectureClosed(r.architecture)).toBe(true);
  });

  it("reconnect is AMBIGUOUS for a rectangle side (parallel neighbours) — explicit choice required", () => {
    expect(deleteWall(rect(), "wall:south", "reconnect")).toMatchObject({ ok: false, code: "RECONNECT_AMBIGUOUS" });
    const gap = ok(deleteWall(rect(), "wall:south", "leave-gap"));
    expect(gap.architecture.walls).toHaveLength(3);
    expect(topologyCodes(gap.architecture)).toContain("ROOM_FOOTPRINT_NOT_CLOSED");
  });

  it("referenced walls cannot be deleted (no dangling wallPlacement / asset ids)", () => {
    const refs: WallReference[] = [{ kind: "cabinet", id: "c1", label: "c", wallId: "w1", spanMm: { startMm: 0, endMm: 500 } }];
    expect(deleteWall(chamfered(), "w1", "reconnect", refs)).toMatchObject({ ok: false, code: "WALL_REFERENCED" });
    expect(deleteWall(chamfered(), "w1", "leave-gap", refs)).toMatchObject({ ok: false, code: "WALL_REFERENCED" });
  });

  it("too few walls to reconnect", () => {
    const tri: RoomArchitecture = {
      schemaVersion: "1.0",
      walls: drawChainToWalls(drawChain([{ x: 0, z: 0 }, { x: 2000, z: 0 }, { x: 0, z: 2000 }, { x: 0, z: 0 }]), { heightMm: 1, thicknessMm: 1 }),
    };
    expect(deleteWall(tri, tri.walls[0]!.id, "reconnect")).toMatchObject({ ok: false, code: "RECONNECT_AMBIGUOUS" });
  });
});

// ─── Presets ──────────────────────────────────────────────────────────

describe("room shape presets", () => {
  it.each([
    ["rectangle", 4, 4000 * 3000],
    ["l-shape", 6, 4000 * 3000 * 0.75],
    ["u-shape", 8, 4000 * 3000 - (4000 / 3) * 1500],
  ] as const)("%s: closed, CCW, valid, correct area", (p, wallCount, area) => {
    const a = preset(p);
    expect(a.walls).toHaveLength(wallCount);
    expect(isArchitectureClosed(a)).toBe(true);
    expect(polygonSignedArea2(extractFloorPolygon(a)!)).toBeGreaterThan(0);
    expect(validateArchitecture(a)).toEqual([]);
    expect(absArea(a)).toBeCloseTo(area, 3);
  });

  it("rectangle reuses legacy ids and equals the legacy derivation", () => {
    expect(preset("rectangle").walls).toEqual(rect().walls);
    expect(preset("rectangle").walls.map((w) => w.id)).toEqual(Object.values(LEGACY_WALL_IDS));
  });

  it("generated ids never reuse reserved ids", () => {
    const walls = generateRoomShapePreset("l-shape", SIZE, ["wall:custom:1", "wall:custom:3"]);
    expect(walls.map((w) => w.id)).not.toContain("wall:custom:1");
    expect(walls.map((w) => w.id)).not.toContain("wall:custom:3");
  });

  it("replaceWalls reports lost openings and refuses when removed walls are referenced", () => {
    const a = rect();
    const withDoor = { ...a, walls: a.walls.map((w) => (w.id === "wall:north" ? { ...w, openings: [{ id: "d", type: "door" as const, offsetMm: 0, widthMm: 900, heightMm: 2000 }] } : w)) };
    const l = generateRoomShapePreset("l-shape", SIZE, withDoor.walls.map((w) => w.id));
    expect(lostOpeningCount(withDoor, l)).toBe(1);
    expect(replaceWalls(withDoor, l, [{ kind: "sceneAsset", id: "a", label: "a", wallId: "wall:east" }])).toMatchObject({ ok: false, code: "WALL_REFERENCED" });
    expect(replaceWalls(withDoor, l).ok).toBe(true);
  });
});

// ─── Triangulation ────────────────────────────────────────────────────

describe("triangulatePolygon (ear clipping)", () => {
  const comb: Vec2Mm[] = [
    { x: 0, z: 0 }, { x: 5000, z: 0 }, { x: 5000, z: 3000 }, { x: 4000, z: 3000 }, { x: 4000, z: 1000 },
    { x: 3000, z: 1000 }, { x: 3000, z: 3000 }, { x: 2000, z: 3000 }, { x: 2000, z: 1000 }, { x: 1000, z: 1000 },
    { x: 1000, z: 3000 }, { x: 0, z: 3000 },
  ];

  const check = (pts: Vec2Mm[]) => {
    const polygon = { pointsMm: pts };
    const tris = triangulatePolygon(polygon);
    expect(tris).toHaveLength(pts.length - 2);
    expect(trianglesArea(tris)).toBeCloseTo(Math.abs(polygonSignedArea2(polygon)) / 2, 3);
    for (const [a, b, c] of tris) {
      const centroid = { x: (a.x + b.x + c.x) / 3, z: (a.z + b.z + c.z) / 3 };
      expect(pointInPolygon(centroid, polygon)).toBe(true);
      expect((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)).toBeGreaterThan(0); // CCW
    }
  };

  it.each(["rectangle", "l-shape", "u-shape"] as const)("%s triangulates exactly", (p) => {
    check(extractFloorPolygon(preset(p))!.pointsMm);
  });

  it("arbitrary concave (comb) polygon triangulates exactly", () => check(comb));
  it("clockwise input is handled", () => check([...comb].reverse()));

  it("the old fan triangulation is wrong for concave rooms (motivation)", () => {
    const u = extractFloorPolygon(preset("u-shape"))!;
    const fanArea = trianglesArea(triangulatePolygonFan(u));
    expect(Math.abs(fanArea - Math.abs(polygonSignedArea2(u)) / 2)).toBeGreaterThan(1);
  });

  it("collinear points produce no slivers", () => {
    const pts = [{ x: 0, z: 0 }, { x: 1000, z: 0 }, { x: 2000, z: 0 }, { x: 2000, z: 1000 }, { x: 0, z: 1000 }];
    const tris = triangulatePolygon({ pointsMm: pts });
    expect(trianglesArea(tris)).toBeCloseTo(2_000_000, 3);
    expect(tris.every(([a, b, c]) => Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)) > 0)).toBe(true);
  });

  it("self-intersecting polygons stay invalid: no triangulation + validation flags the crossing", () => {
    const bowtie = [{ x: 0, z: 0 }, { x: 2000, z: 2000 }, { x: 2000, z: 0 }, { x: 0, z: 2000 }];
    expect(triangulatePolygon({ pointsMm: bowtie })).toEqual([]);
    const walls = drawChainToWalls({ points: bowtie, closed: true }, { heightMm: 2400, thicknessMm: 50 });
    const issues = validateArchitectureTopology({ schemaVersion: "1.0", walls });
    const crossing = issues.find((i) => i.code === "ROOM_WALLS_SELF_INTERSECT")!;
    expect(crossing).toBeDefined();
    expect(crossing.relatedWallIds).toHaveLength(2);
  });
});

// ─── Visibility ───────────────────────────────────────────────────────

describe("3D wall visibility (visualization only)", () => {
  const walls = rect().walls;
  const front = { x: 2000, z: -4000 }; // outside, beyond the south wall

  it("the wall between camera and interior is occluding; the rear wall is not", () => {
    const s = wall(rect(), "wall:south");
    const n = wall(rect(), "wall:north");
    expect(isWallOccludingView(s, front, walls)).toBe(true);
    expect(isWallOccludingView(n, front, walls)).toBe(false);
  });

  it("modes: auto fades, hide-occluding hides, all shows everything", () => {
    expect(computeWallVisibility({ walls, cameraMm: front, mode: "auto" })).toEqual({
      "wall:south": "faded", "wall:east": "visible", "wall:north": "visible", "wall:west": "visible",
    });
    expect(computeWallVisibility({ walls, cameraMm: front, mode: "hide-occluding" })["wall:south"]).toBe("hidden");
    expect(Object.values(computeWallVisibility({ walls, cameraMm: front, mode: "all" }))).toEqual(Array(4).fill("visible"));
  });

  it("a corner camera fades both near walls", () => {
    const v = computeWallVisibility({ walls, cameraMm: { x: 6000, z: -3000 }, mode: "auto" });
    expect([v["wall:south"], v["wall:east"], v["wall:north"], v["wall:west"]]).toEqual(["faded", "faded", "visible", "visible"]);
  });

  it("the selected (edited) wall always stays visible", () => {
    expect(computeWallVisibility({ walls, cameraMm: front, mode: "hide-occluding", keepVisibleWallIds: ["wall:south"] })["wall:south"]).toBe("visible");
  });

  it("camera inside the room → nothing hidden", () => {
    expect(Object.values(computeWallVisibility({ walls, cameraMm: { x: 2000, z: 1500 }, mode: "auto" }))).toEqual(Array(4).fill("visible"));
  });

  it("uses geometry, not wall names: a clockwise or custom room works the same", () => {
    const cw: WallDefinition[] = [...walls].reverse().map((w) => ({ ...w, id: `x${w.id}`, startMm: w.endMm, endMm: w.startMm }));
    const v = computeWallVisibility({ walls: cw, cameraMm: front, mode: "auto" });
    expect(v["xwall:south"]).toBe("faded");
    expect(v["xwall:north"]).toBe("visible");
  });
});

// ─── Legacy + references ──────────────────────────────────────────────

describe("legacy compatibility", () => {
  const room = { width: 4800, height: 2400, depth: 5400, metadata: null };

  it("legacy rooms still derive the exact rectangle", () => {
    const a = getRoomArchitecture(room);
    expect(a.walls.map((w) => [w.id, w.startMm, w.endMm])).toEqual([
      ["wall:south", { x: 0, z: 0 }, { x: 4800, z: 0 }],
      ["wall:east", { x: 4800, z: 0 }, { x: 4800, z: 5400 }],
      ["wall:north", { x: 4800, z: 5400 }, { x: 0, z: 5400 }],
      ["wall:west", { x: 0, z: 5400 }, { x: 0, z: 0 }],
    ]);
    expect(isLegacyRoomArchitecture(room)).toBe(true);
  });

  it("Convert to Custom preserves geometry and other metadata keys", () => {
    const meta = { roomType: "kitchen" };
    const converted = { ...room, metadata: withRoomArchitecture(meta, deriveDefaultRoomArchitecture(room)) };
    expect(isLegacyRoomArchitecture(converted)).toBe(false);
    expect(getRoomArchitecture(converted)).toEqual(getRoomArchitecture(room));
    expect((converted.metadata as Record<string, unknown>).roomType).toBe("kitchen");
  });

  it("malformed stored architecture counts as legacy (renderer already derives the rectangle)", () => {
    expect(isLegacyRoomArchitecture({ metadata: { architecture: { walls: "nope" } } })).toBe(true);
  });
});

describe("collectWallReferences", () => {
  it("collects cabinet wallPlacement spans and wall-attached scene assets only", () => {
    const refs = collectWallReferences({
      cabinets: [
        { id: "c1", name: "Base 600", width: 600, parameters: { wallPlacement: { wallId: "wall:south", offsetMm: 100, baseElevationMm: 0, facing: "into-room" } } },
        { id: "c2", name: "Free", width: 600, parameters: {} },
      ],
      sceneAssets: [
        { id: "a1", placement: { mode: "wall", wall: { wallId: "wall:east", localPositionMm: { x: 1, y: 2, z: 0 } } } },
        { id: "a2", placement: { mode: "free" } },
      ],
    });
    expect(refs).toEqual([
      { kind: "cabinet", id: "c1", label: "Base 600", wallId: "wall:south", spanMm: { startMm: 100, endMm: 700 } },
      { kind: "sceneAsset", id: "a1", label: "Scene asset", wallId: "wall:east" },
    ]);
  });
});

// ─── Manufacturing regression (source boundaries) ─────────────────────

describe("architecture editing stays out of manufacturing", () => {
  const HERE = dirname(fileURLToPath(import.meta.url));
  const read = (rel: string) => readFileSync(resolve(HERE, rel), "utf8");

  it.each(["../editing.ts", "../draw-chain.ts", "../presets.ts", "../snapping.ts", "../wall-visibility.ts", "../references.ts"])(
    "%s imports no CAD / cutlist / BOM / CNC code",
    (f) => {
      const imports = [...read(f).matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]!);
      expect(imports.length).toBeGreaterThan(0);
      for (const spec of imports) {
        expect(spec).not.toMatch(/compile|cutlist|bom|dxf|cnc|nesting|gcode|parts|manufactur|geometry/i);
      }
      expect(read(f)).not.toMatch(/\bcompileUnit\(/);
    },
  );

  it("the Room PATCH route never triggers CAD / part regeneration", () => {
    const route = read("../../../../../../apps/api/src/app/api/projects/[id]/rooms/[roomId]/route.ts");
    expect(route).not.toMatch(/cadService|regenerate|replaceCabinetParts|compileUnit|cabinetPart/);
    expect(route).toMatch(/prisma\.room\.update\(/);
  });
});
