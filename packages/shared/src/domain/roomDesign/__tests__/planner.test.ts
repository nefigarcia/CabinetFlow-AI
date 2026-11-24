import { describe, expect, it } from "vitest";
import { getCabinetWallPlacement } from "../../cabinets/wall-placement";
import { resolveWallAttachedSceneAssetTransform } from "../../architecture/wall-attachment-resolver";
import { assetFacing, footprintsCollide } from "../geometry";
import { removePlanItems, resolveRoomDesignPlan } from "../planner";
import type { RoomDesignPlanInput } from "../schema";
import {
  ART,
  CATALOG,
  COFFEE,
  FRIDGE,
  PLANT,
  RUG,
  SIDE,
  SOFA,
  WASHER,
  cabinetRow,
  context,
  door,
  lShapedRoom,
  legacyRoom,
  plan,
  rectWithOpenings,
  window_,
} from "./fixtures";

type CabInput = NonNullable<RoomDesignPlanInput["cabinets"]>[number];
type AssetInput = NonNullable<RoomDesignPlanInput["sceneAssets"]>[number];

const base = (clientId: string, wallId: string, extra: Record<string, unknown> = {}, over: Partial<CabInput> = {}): CabInput => ({
  clientId,
  name: clientId,
  type: "base",
  width: 600,
  height: 876,
  depth: 610,
  placement: { kind: "wall", wallId, ...extra },
  ...over,
});

const floor = (clientId: string, def: string, relationship: Record<string, unknown>): AssetInput =>
  ({ clientId, assetDefinitionId: def, placement: { kind: "floor", relationship } }) as AssetInput;

function resolve(room: ReturnType<typeof legacyRoom>, p: Partial<RoomDesignPlanInput>, ctxOpts: Parameters<typeof context>[1] = {}) {
  return resolveRoomDesignPlan({ plan: plan(p), context: context(room, ctxOpts), catalog: CATALOG });
}

const codes = (r: ReturnType<typeof resolve>) => r.issues.map((i) => i.code);
const errors = (r: ReturnType<typeof resolve>) => r.issues.filter((i) => i.severity === "error").map((i) => i.code);

describe("wall cabinet planning", () => {
  it("a cabinet in a valid interval is placed with canonical wallPlacement", () => {
    const r = resolve(legacyRoom(), { cabinets: [base("b1", "wall:south", { offsetMm: 1000 })] });
    expect(errors(r)).toEqual([]);
    const c = r.cabinets[0]!;
    expect(c.placement).toEqual({ kind: "wall", wallId: "wall:south", offsetMm: 1000, elevationMm: 0 });
    expect(getCabinetWallPlacement({ parameters: c.parameters })).toEqual({
      wallId: "wall:south",
      offsetMm: 1000,
      baseElevationMm: 0,
      facing: "into-room",
    });
    expect([c.posX, c.posY, c.posZ]).toEqual([1000, 0, 0]);
    expect(c.parameters.finishStyle).toBe("light_oak");
    expect(r.summary.canApply).toBe(true);
  });

  it("multiple cabinets chain along the same wall without overlap", () => {
    const r = resolve(legacyRoom(), {
      cabinets: [base("b1", "wall:south"), base("b2", "wall:south"), base("b3", "wall:south", {}, { width: 900 })],
    });
    expect(r.cabinets.map((c) => (c.placement.kind === "wall" ? c.placement.offsetMm : -1))).toEqual([0, 600, 1200]);
    expect(errors(r)).toEqual([]);
  });

  it("cabinets on multiple walls resolve with wall-derived world positions", () => {
    const r = resolve(legacyRoom(), {
      cabinets: [base("s1", "wall:south"), base("e1", "wall:east", { offsetMm: 1000 }), base("n1", "wall:north", { offsetMm: 1000 })],
    });
    expect(errors(r)).toEqual([]);
    expect(r.summary.wallsUsed.sort()).toEqual(["wall:east", "wall:north", "wall:south"]);
    const east = r.cabinets.find((c) => c.clientId === "e1")!;
    // East wall runs (5000,0)→(5000,4000); offset 1000 → back-left corner at (5000, 1000).
    expect([east.posX, east.posZ]).toEqual([5000, 1000]);
    // Footprint extends INTO the room (−X).
    expect(east.footprint.center.x).toBeCloseTo(5000 - 305);
  });

  it("perpendicular runs never overlap in the corner (second run shifts by the depth)", () => {
    const r = resolve(legacyRoom(), {
      cabinets: [base("s1", "wall:south", { anchor: "end" }), base("e1", "wall:east", { offsetMm: 0 })],
    });
    const east = r.cabinets.find((c) => c.clientId === "e1")!;
    expect(east.placement.kind === "wall" && east.placement.offsetMm).toBe(610);
    expect(codes(r)).toContain("CABINET_POSITION_ADJUSTED");
    expect(footprintsCollide(r.cabinets[0]!.footprint, east.footprint)).toBe(false);
  });

  it("a cabinet requested across a door is moved off it (warning) — never persisted across the opening", () => {
    const r = resolve(rectWithOpenings({ south: [door("d1", 1000)] }), { cabinets: [base("b1", "wall:south", { offsetMm: 1100 })] });
    const c = r.cabinets[0]!;
    const off = c.placement.kind === "wall" ? c.placement.offsetMm : NaN;
    expect(off + 600 <= 950 || off >= 1950).toBe(true);
    expect(codes(r)).toContain("CABINET_POSITION_ADJUSTED");
  });

  it("a cabinet that cannot avoid a door is rejected", () => {
    const room = { ...legacyRoom(1000, 3000), metadata: null };
    const arch = context(room).architecture;
    arch.walls[0]!.openings = [door("d1", 50, 900)];
    const r = resolveRoomDesignPlan({
      plan: plan({ cabinets: [base("b1", "wall:south", { offsetMm: 0 })] }),
      context: context({ ...room, metadata: { architecture: arch } }),
      catalog: CATALOG,
    });
    expect(errors(r)).toEqual(["CABINET_OVERLAPS_OPENING"]);
    expect(r.summary.canApply).toBe(false);
    expect(r.unresolved).toEqual([expect.objectContaining({ clientId: "b1", code: "CABINET_OVERLAPS_OPENING" })]);
  });

  it("window: base under a high sill is fine; upper / tall across it are moved or rejected", () => {
    const room = rectWithOpenings({ south: [window_("w1", 1000, 3000, 1000)] });
    const ok = resolve(room, { cabinets: [base("sink", "wall:south", { anchor: "under_window" }, { type: "sink_base", width: 900 })] });
    expect(errors(ok)).toEqual([]);
    const sink = ok.cabinets[0]!;
    expect(sink.placement.kind === "wall" && sink.placement.offsetMm).toBe(2050); // centred under the window

    const upper = resolve(room, {
      cabinets: [base("u1", "wall:south", { offsetMm: 2000 }, { type: "wall", height: 762, depth: 305 })],
    });
    const u = upper.cabinets[0]!;
    expect(u.placement.kind === "wall" && u.placement.elevationMm).toBe(1400);
    const uo = u.placement.kind === "wall" ? u.placement.offsetMm : NaN;
    expect(uo + 600 <= 950 || uo >= 4050).toBe(true);

    const narrow = rectWithOpenings({ south: [window_("w1", 100, 4800, 1000)] });
    const tall = resolve(narrow, { cabinets: [base("t1", "wall:south", { offsetMm: 1000 }, { type: "tall", height: 2134 })] });
    expect(errors(tall)).toEqual(["CABINET_OVERLAPS_OPENING"]);
  });

  it("unknown wall id is rejected (referential)", () => {
    const r = resolve(legacyRoom(), { cabinets: [base("b1", "wall:back")] });
    expect(errors(r)).toEqual(["WALL_NOT_FOUND"]);
  });

  it("cabinet wider than the wall / taller than the wall are rejected", () => {
    expect(errors(resolve(legacyRoom(), { cabinets: [base("b1", "wall:east", {}, { width: 4500 })] }))).toEqual(["CABINET_DOES_NOT_FIT_WALL"]);
    expect(errors(resolve(legacyRoom(), { cabinets: [base("b1", "wall:east", {}, { type: "tall", height: 2600 })] }))).toEqual([
      "CABINET_EXCEEDS_WALL_HEIGHT",
    ]);
  });

  it("existing cabinets are preserved and avoided", () => {
    const existing = cabinetRow({
      id: "c-existing",
      parameters: { wallPlacement: { wallId: "wall:south", offsetMm: 0, baseElevationMm: 0, facing: "into-room" } },
    });
    const r = resolve(legacyRoom(), { cabinets: [base("b1", "wall:south", { offsetMm: 0 })] }, { cabinets: [existing] });
    const c = r.cabinets[0]!;
    expect(c.placement.kind === "wall" && c.placement.offsetMm).toBe(600);
    expect(r.cabinets.map((x) => x.clientId)).toEqual(["b1"]); // never re-emits existing rows
  });

  it("works on custom (L-shaped) walls", () => {
    const r = resolve(lShapedRoom(), {
      cabinets: [base("a", "wall:custom:1"), base("b", "wall:custom:4", { anchor: "center" }), base("c", "wall:custom:6")],
    });
    expect(errors(r)).toEqual([]);
    expect(r.summary.wallsUsed).toEqual(["wall:custom:1", "wall:custom:4", "wall:custom:6"]);
  });

  it("corner cabinets are allowed but flagged as unverified", () => {
    const r = resolve(legacyRoom(), { cabinets: [base("c1", "wall:south", {}, { type: "corner", width: 900 })] });
    expect(codes(r)).toContain("CORNER_CABINET_UNVERIFIED");
    expect(r.summary.canApply).toBe(true);
  });
});

describe("free cabinets (islands)", () => {
  const island = (extra: Record<string, unknown>): CabInput =>
    ({ clientId: "island", name: "Island", type: "island", width: 1524, height: 914, depth: 762, placement: { kind: "free", ...extra } }) as CabInput;

  it("island centred in the room stays inside the polygon, axis-aligned min-corner", () => {
    const r = resolve(legacyRoom(), { cabinets: [island({ relationship: { kind: "center_in_room" } })] });
    expect(errors(r)).toEqual([]);
    const c = r.cabinets[0]!;
    expect([c.posX, c.posZ]).toEqual([2500 - 762, 2000 - 381]);
    expect(c.parameters.wallPlacement).toBeUndefined();
  });

  it("island outside the room is pulled back inside or rejected — never persisted outside", () => {
    const r = resolve(legacyRoom(), { cabinets: [island({ positionMm: { x: 9000, z: 9000 } })] });
    expect(errors(r)).toEqual(["CABINET_OUTSIDE_ROOM"]);
    const inside = resolve(legacyRoom(), { cabinets: [island({ positionMm: { x: 4900, z: 2000 } })] });
    expect(errors(inside)).toEqual([]);
    expect(codes(inside)).toContain("PLACEMENT_ADJUSTED");
    const c = inside.cabinets[0]!;
    expect(c.posX + 1524).toBeLessThanOrEqual(5000);
  });

  it("island in the notch of an L-shaped room is rejected/moved (polygon, not bounding box)", () => {
    const r = resolve(lShapedRoom(), { cabinets: [island({ positionMm: { x: 4500, z: 4000 } })] });
    // (4500, 4000) is outside the L; the planner may only use a spot inside.
    const c = r.cabinets[0];
    if (c) {
      expect(c.footprint.center.x < 3000 || c.footprint.center.z < 3000).toBe(true);
    } else {
      expect(errors(r)).toEqual(["CABINET_OUTSIDE_ROOM"]);
    }
  });

  it("wall-type cabinet cannot float", () => {
    const r = resolve(legacyRoom(), {
      cabinets: [{ ...island({ relationship: { kind: "center_in_room" } }), type: "wall" } as CabInput],
    });
    expect(errors(r)).toEqual(["CABINET_PLACEMENT_UNSUPPORTED"]);
  });
});

describe("scene asset planning", () => {
  it("unknown definition id is rejected and never resolved", () => {
    const r = resolve(legacyRoom(), { sceneAssets: [floor("x", "def-invented", { kind: "center_in_room" })] });
    expect(errors(r)).toEqual(["ASSET_DEFINITION_NOT_FOUND"]);
    expect(r.sceneAssets).toEqual([]);
  });

  it("an existing catalog asset is placed inside the room with a free instance placement", () => {
    const r = resolve(legacyRoom(), { sceneAssets: [floor("sofa", SOFA.id, { kind: "center_in_room" })] });
    expect(errors(r)).toEqual([]);
    const a = r.sceneAssets[0]!;
    expect(a.create).toEqual({
      assetDefinitionId: SOFA.id,
      positionMm: { x: 2500, y: 0, z: 2000 },
      rotationDeg: { x: 0, y: 0, z: 0 },
      placement: { mode: "free" },
    });
  });

  it("against_wall: back to the wall, facing into the room", () => {
    const r = resolve(legacyRoom(), { sceneAssets: [floor("fridge", FRIDGE.id, { kind: "against_wall", wallId: "wall:north" })] });
    const a = r.sceneAssets[0]!;
    // North wall inward normal = −Z → asset faces −Z.
    const f = assetFacing(a.create.rotationDeg!.y);
    expect(f.x).toBeCloseTo(0);
    expect(f.z).toBeCloseTo(-1);
    expect(a.create.positionMm.z).toBe(4000 - 380 - 20);
    expect(a.create.positionMm.x).toBe(2500);
  });

  it("face_wall: sofa faces the media wall from the viewing distance", () => {
    const r = resolve(legacyRoom(6000, 6000), {
      cabinets: [base("media", "wall:north", { anchor: "center" }, { width: 2400, height: 610, depth: 457 })],
      sceneAssets: [floor("sofa", SOFA.id, { kind: "face_wall", wallId: "wall:north" })],
    });
    expect(errors(r)).toEqual([]);
    const sofa = r.sceneAssets[0]!;
    const f = assetFacing(sofa.create.rotationDeg!.y);
    expect(f.z).toBeCloseTo(1); // looking at the north wall (+Z)
    expect(sofa.create.positionMm.x).toBe(3000); // centred on the media run
    expect(6000 - sofa.create.positionMm.z - 460).toBeCloseTo(2400, -2);
  });

  it("in_front_of + under + left/right: a convincing living-room group", () => {
    const r = resolve(legacyRoom(6000, 6000), {
      sceneAssets: [
        floor("sofa", SOFA.id, { kind: "against_wall", wallId: "wall:south" }),
        floor("coffee", COFFEE.id, { kind: "in_front_of", targetClientId: "sofa" }),
        floor("rug", RUG.id, { kind: "under", targetClientId: "coffee" }),
        floor("side-l", SIDE.id, { kind: "left_of", targetClientId: "sofa" }),
        floor("side-r", SIDE.id, { kind: "right_of", targetClientId: "sofa" }),
        floor("plant", PLANT.id, { kind: "near", targetClientId: "side-r" }),
      ],
    });
    expect(errors(r)).toEqual([]);
    const by = Object.fromEntries(r.sceneAssets.map((a) => [a.clientId, a.create.positionMm]));
    // Sofa against south wall faces +Z; coffee table 450 mm in front of it.
    expect(by.coffee!.z - by.sofa!.z).toBeCloseTo(460 + 450 + 300);
    expect(by.rug).toEqual(by.coffee);
    expect(Math.abs(by["side-l"]!.x - by.sofa!.x)).toBeCloseTo(1100 + 100 + 250);
    expect(Math.sign(by["side-l"]!.x - by.sofa!.x)).toBe(-Math.sign(by["side-r"]!.x - by.sofa!.x));
    // Nothing collides with anything else (rug is flat).
    const solid = r.sceneAssets.filter((a) => !a.flat);
    for (let i = 0; i < solid.length; i++)
      for (let j = i + 1; j < solid.length; j++) expect(footprintsCollide(solid[i]!.footprint, solid[j]!.footprint)).toBe(false);
  });

  it("asset vs asset collision is resolved by search, not overlapped", () => {
    const r = resolve(legacyRoom(), {
      sceneAssets: [floor("a", SOFA.id, { kind: "center_in_room" }), floor("b", SOFA.id, { kind: "center_in_room" })],
    });
    expect(errors(r)).toEqual([]);
    expect(footprintsCollide(r.sceneAssets[0]!.footprint, r.sceneAssets[1]!.footprint)).toBe(false);
    expect(codes(r)).toContain("PLACEMENT_ADJUSTED");
  });

  it("asset vs cabinet: never placed inside a cabinet", () => {
    const r = resolve(legacyRoom(), {
      cabinets: [base("b1", "wall:south", { offsetMm: 2000 })],
      sceneAssets: [{ clientId: "w", assetDefinitionId: WASHER.id, placement: { kind: "floor", positionMm: { x: 2300, z: 300 } } }],
    });
    expect(errors(r)).toEqual([]);
    expect(footprintsCollide(r.sceneAssets[0]!.footprint, r.cabinets[0]!.footprint)).toBe(false);
  });

  it("asset intersecting a wall is moved inside; asset outside an irregular room is never placed outside", () => {
    const r = resolve(legacyRoom(), { sceneAssets: [{ clientId: "p", assetDefinitionId: PLANT.id, placement: { kind: "floor", positionMm: { x: 100, z: 2000 } } }] });
    expect(errors(r)).toEqual([]);
    expect(r.sceneAssets[0]!.create.positionMm.x).toBeGreaterThanOrEqual(225);

    const l = resolve(lShapedRoom(), { sceneAssets: [{ clientId: "p", assetDefinitionId: PLANT.id, placement: { kind: "floor", positionMm: { x: 5500, z: 4500 } } }] });
    const p = l.sceneAssets[0];
    if (p) expect(p.create.positionMm.x < 3000 || p.create.positionMm.z < 3000).toBe(true);
    else expect(errors(l)).toContain("ASSET_OUTSIDE_ROOM");

    const far = resolve(lShapedRoom(), { sceneAssets: [{ clientId: "p", assetDefinitionId: PLANT.id, placement: { kind: "floor", positionMm: { x: 20000, z: 20000 } } }] });
    expect(errors(far)).toEqual(["ASSET_OUTSIDE_ROOM"]);
  });

  it("door circulation is kept clear for furniture but rugs may cross it", () => {
    const room = rectWithOpenings({ south: [door("d1", 2000)] });
    const r = resolve(room, {
      sceneAssets: [
        { clientId: "chair", assetDefinitionId: SIDE.id, placement: { kind: "floor", positionMm: { x: 2450, z: 400 } } },
        { clientId: "mat", assetDefinitionId: RUG.id, placement: { kind: "floor", positionMm: { x: 2450, z: 1000 } } },
      ],
    });
    const chair = r.sceneAssets.find((a) => a.clientId === "chair")!;
    const mat = r.sceneAssets.find((a) => a.clientId === "mat")!;
    const inZone = (x: number, z: number, h: number) => x + h > 2000 && x - h < 2900 && z - h < 900;
    expect(inZone(chair.create.positionMm.x, chair.create.positionMm.z, 250)).toBe(false);
    expect(mat.create.positionMm).toEqual({ x: 2450, y: 0, z: 1000 });
  });

  it("wall-attached asset resolves through the existing wall-attachment resolver", () => {
    const r = resolve(legacyRoom(), {
      sceneAssets: [{ clientId: "art", assetDefinitionId: ART.id, placement: { kind: "wall", wallId: "wall:east", offsetMm: 2000 } }],
    });
    expect(errors(r)).toEqual([]);
    const a = r.sceneAssets[0]!;
    expect(a.create.placement).toEqual({ mode: "wall", wall: { wallId: "wall:east", localPositionMm: { x: 2000, y: 1200, z: 0 } } });
    const ref = resolveWallAttachedSceneAssetTransform({
      attachment: a.create.placement!.wall!,
      definition: { dimensionsMm: { widthMm: ART.widthMm, heightMm: ART.heightMm, depthMm: ART.depthMm } },
      architecture: context(legacyRoom()).architecture,
    })!;
    expect(a.create.positionMm.x).toBeCloseTo(ref.positionMm.x);
    expect(a.create.positionMm.z).toBeCloseTo(ref.positionMm.z);
    expect(a.create.rotationDeg!.y).toBeCloseTo(ref.rotationDeg.y);
  });

  it("wall asset avoids windows on its wall", () => {
    const r = resolve(rectWithOpenings({ north: [window_("w", 2000, 1500, 900)] }), {
      sceneAssets: [{ clientId: "art", assetDefinitionId: ART.id, placement: { kind: "wall", wallId: "wall:north", offsetMm: 2750 } }],
    });
    const x = r.sceneAssets[0]!.create.placement!.wall!.localPositionMm.x;
    expect(x + 500 <= 1950 || x - 500 >= 3550).toBe(true);
  });

  it("mount capability is respected (wall-only on floor → error; floor asset on wall → converted)", () => {
    const wallOnFloor = resolve(legacyRoom(), { sceneAssets: [floor("art", ART.id, { kind: "center_in_room" })] });
    expect(errors(wallOnFloor)).toEqual(["ASSET_PLACEMENT_UNSUPPORTED"]);
    const sofaOnWall = resolve(legacyRoom(), {
      sceneAssets: [{ clientId: "s", assetDefinitionId: SOFA.id, placement: { kind: "wall", wallId: "wall:west" } }],
    });
    expect(codes(sofaOnWall)).toEqual(["ASSET_PLACEMENT_CONVERTED"]);
    expect(sofaOnWall.sceneAssets[0]!.create.placement).toEqual({ mode: "free" });
  });

  it("relationship to a missing target and cycles are errors", () => {
    expect(errors(resolve(legacyRoom(), { sceneAssets: [floor("c", COFFEE.id, { kind: "in_front_of", targetClientId: "nope" })] }))).toEqual([
      "RELATIONSHIP_TARGET_NOT_FOUND",
    ]);
    const cyc = resolve(legacyRoom(), {
      sceneAssets: [floor("a", SIDE.id, { kind: "near", targetClientId: "b" }), floor("b", SIDE.id, { kind: "near", targetClientId: "a" })],
    });
    expect(errors(cyc)).toEqual(["RELATIONSHIP_CYCLE", "RELATIONSHIP_CYCLE"]);
  });

  it("existing scene assets are avoided and can be relationship targets", () => {
    const r = resolve(
      legacyRoom(),
      { sceneAssets: [floor("c", COFFEE.id, { kind: "in_front_of", targetClientId: "inst-1" })] },
      {
        sceneAssets: [
          { id: "inst-1", assetDefinitionId: SOFA.id, positionMm: { x: 2500, y: 0, z: 600 }, rotationDeg: { x: 0, y: 180, z: 0 }, placement: { mode: "free" } },
        ],
        assetDefinitions: [{ id: SOFA.id, name: SOFA.name, category: "furniture", widthMm: 2200, heightMm: 840, depthMm: 920 }],
      },
    );
    expect(errors(r)).toEqual([]);
    expect(r.sceneAssets[0]!.create.positionMm.z).toBeGreaterThan(600 + 460);
  });
});

describe("plan-level behaviour", () => {
  it("empty plan cannot be applied", () => {
    const r = resolve(legacyRoom(), {});
    expect(errors(r)).toEqual(["EMPTY_PLAN"]);
    expect(r.summary.canApply).toBe(false);
  });

  it("architecture operations are deferred (warning), never applied", () => {
    const r = resolve(legacyRoom(), {
      cabinets: [base("b", "wall:south")],
      architectureOperations: [{ kind: "add_opening", wallId: "wall:south", openingType: "door", widthMm: 914, heightMm: 2032 }],
    });
    expect(codes(r)).toEqual(["ARCHITECTURE_OPERATION_DEFERRED"]);
    expect(r.summary.canApply).toBe(true);
  });

  it("unavailable assets surface in the summary and are never resolved", () => {
    const r = resolve(legacyRoom(), {
      cabinets: [base("b", "wall:south")],
      unavailableAssets: [{ category: "seating", description: "bar stool", quantity: 2 }],
    });
    expect(r.summary.unavailableAssets).toEqual([{ category: "seating", description: "bar stool", quantity: 2 }]);
    expect(r.sceneAssets).toEqual([]);
  });

  it("is deterministic", () => {
    const p: Partial<RoomDesignPlanInput> = {
      cabinets: [base("b1", "wall:south"), base("b2", "wall:east")],
      sceneAssets: [floor("s", SOFA.id, { kind: "center_in_room" }), floor("c", COFFEE.id, { kind: "in_front_of", targetClientId: "s" })],
    };
    expect(resolve(legacyRoom(), p)).toEqual(resolve(legacyRoom(), p));
  });

  it("removing an errored item makes the remaining plan applicable", () => {
    const p = plan({ cabinets: [base("ok", "wall:south"), base("bad", "wall:nowhere")] });
    const ctx = context(legacyRoom());
    expect(resolveRoomDesignPlan({ plan: p, context: ctx, catalog: CATALOG }).summary.canApply).toBe(false);
    const fixed = resolveRoomDesignPlan({ plan: removePlanItems(p, ["bad"]), context: ctx, catalog: CATALOG });
    expect(fixed.summary.canApply).toBe(true);
  });

  it("V1 kitchen: multi-wall runs + island + appliance assets", () => {
    const room = rectWithOpenings({ south: [window_("w1", 1800, 1400, 1050)], west: [door("d1", 1500)] });
    const r = resolve(room, {
      cabinets: [
        base("s1", "wall:south", {}, { width: 900 }),
        base("sink", "wall:south", { anchor: "under_window" }, { type: "sink_base", width: 900 }),
        base("s3", "wall:south", { anchor: "end" }, { type: "drawer_base", width: 600 }),
        base("e1", "wall:east", { offsetMm: 700 }, { type: "tall", height: 2134 }),
        base("u1", "wall:north", { offsetMm: 1000 }, { type: "wall", height: 762, depth: 305 }),
        { clientId: "island", name: "Island", type: "island", width: 1800, height: 914, depth: 900, placement: { kind: "free", relationship: { kind: "center_in_room" } } },
      ],
      sceneAssets: [floor("fridge", FRIDGE.id, { kind: "against_wall", wallId: "wall:east", offsetMm: 2200 })],
    });
    expect(errors(r)).toEqual([]);
    expect(r.cabinets).toHaveLength(6);
    expect(r.summary.wallsUsed.sort()).toEqual(["wall:east", "wall:north", "wall:south"]);
    const all = [...r.cabinets.map((c) => c.footprint), ...r.sceneAssets.map((a) => a.footprint)];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) expect(footprintsCollide(all[i]!, all[j]!)).toBe(false);
  });
});
