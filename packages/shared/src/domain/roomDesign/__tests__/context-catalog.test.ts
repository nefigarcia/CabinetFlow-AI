import { describe, expect, it } from "vitest";
import { LEGACY_WALL_IDS } from "../../architecture/legacy-adapter";
import {
  buildPlanningAssetCatalog,
  derivePlanningAssetKind,
  derivePlanningAssetMount,
} from "../asset-catalog";
import { serializeContextForModel, wallCompassSide } from "../context";
import { buildRoomDesignUserMessage, serializeCatalogForModel } from "../prompt";
import {
  getUsableWallIntervals,
  mergeIntervals,
  subtractIntervals,
} from "../wall-intervals";
import { CATALOG, ORG, cabinetRow, context, door, lShapedRoom, legacyRoom, record, rectWithOpenings, window_ } from "./fixtures";

describe("RoomPlanningContext", () => {
  it("legacy rectangle emits the four deterministic walls", () => {
    const ctx = context(legacyRoom());
    expect(ctx.walls.map((w) => w.id)).toEqual([
      LEGACY_WALL_IDS.south,
      LEGACY_WALL_IDS.east,
      LEGACY_WALL_IDS.north,
      LEGACY_WALL_IDS.west,
    ]);
    expect(ctx.room.customShape).toBe(false);
    expect(ctx.walls[0]!.lengthMm).toBe(5000);
    expect(ctx.room.centroidMm).toEqual({ x: 2500, z: 2000 });
    expect(ctx.room.floorAreaM2).toBe(20);
  });

  it("custom walls are preserved with their ids", () => {
    const ctx = context(lShapedRoom());
    expect(ctx.room.customShape).toBe(true);
    expect(ctx.walls.map((w) => w.id)).toEqual([1, 2, 3, 4, 5, 6].map((i) => `wall:custom:${i}`));
    expect(ctx.walls.map((w) => w.lengthMm)).toEqual([6000, 3000, 3000, 2000, 3000, 5000]);
    expect(ctx.room.floorAreaM2).toBe(24);
  });

  it("openings are included per wall", () => {
    const ctx = context(rectWithOpenings({ south: [door("d1", 1000)], north: [window_("w1", 2000)] }));
    const south = ctx.walls.find((w) => w.id === "wall:south")!;
    const north = ctx.walls.find((w) => w.id === "wall:north")!;
    expect(south.openings).toEqual([expect.objectContaining({ id: "d1", type: "door", offsetMm: 1000, widthMm: 900, sillHeightMm: 0 })]);
    expect(north.openings).toEqual([expect.objectContaining({ id: "w1", type: "window", sillHeightMm: 1000 })]);
  });

  it("usable intervals subtract openings per band (door blocks base; window only blocks upper)", () => {
    const ctx = context(rectWithOpenings({ south: [door("d1", 1000), window_("w1", 2800, 1200, 1000)] }));
    const south = ctx.walls.find((w) => w.id === "wall:south")!;
    // 50 mm side clearance around openings.
    expect(south.usableIntervalsMm.base).toEqual([
      [0, 950],
      [1950, 5000],
    ]);
    expect(south.usableIntervalsMm.upper).toEqual([
      [0, 950],
      [1950, 2750],
      [4050, 5000],
    ]);
  });

  it("existing wall cabinets are subtracted from usable intervals", () => {
    const ctx = context(legacyRoom(), {
      cabinets: [
        cabinetRow({
          id: "c1",
          parameters: { wallPlacement: { wallId: "wall:south", offsetMm: 0, baseElevationMm: 0, facing: "into-room" } },
        }),
      ],
    });
    const south = ctx.walls.find((w) => w.id === "wall:south")!;
    expect(south.usableIntervalsMm.base).toEqual([[600, 5000]]);
    expect(south.usableIntervalsMm.upper).toEqual([[0, 5000]]);
    expect(ctx.existing.cabinets[0]).toEqual(expect.objectContaining({ id: "c1", wallId: "wall:south", offsetMm: 0 }));
  });

  it("compass side uses the outward normal (+Z north)", () => {
    const ctx = context(legacyRoom());
    expect(ctx.walls.map((w) => w.side)).toEqual(["south", "east", "north", "west"]);
    expect(wallCompassSide({ startMm: { x: 0, z: 0 }, endMm: { x: 1000, z: 0 } })).toBe("south");
  });

  it("model projection carries ids/openings/intervals but no architecture or footprints", () => {
    const ctx = context(rectWithOpenings({ south: [door("d1", 1000)] }), {
      cabinets: [cabinetRow({ id: "c1" })],
    });
    const json = JSON.stringify(serializeContextForModel(ctx));
    expect(json).toContain("wall:south");
    expect(json).toContain("usableIntervalsMm");
    expect(json).toContain('"d1"');
    expect(json).not.toContain("footprint");
    expect(json).not.toContain("schemaVersion");
    expect(json).not.toContain("thicknessMm");
  });
});

describe("wall intervals", () => {
  it("subtracts door and window from a 5000 mm wall", () => {
    expect(
      subtractIntervals(5000, [
        [1000, 1900],
        [2800, 4000],
      ]),
    ).toEqual([
      [0, 1000],
      [1900, 2800],
      [4000, 5000],
    ]);
  });

  it("merges overlapping blocks and clips to the wall", () => {
    expect(mergeIntervals([[-100, 300], [200, 500], [4900, 5200]], 5000)).toEqual([
      [0, 500],
      [4900, 5000],
    ]);
  });

  it("base band under a high window stays usable", () => {
    const room = rectWithOpenings({ south: [window_("w", 1000, 1500, 1050)] });
    const ctx = context(room);
    const wall = ctx.architecture.walls[0]!;
    expect(getUsableWallIntervals({ wall, band: { yMin: 0, yMax: 900 } })).toEqual([[0, 5000]]);
    expect(getUsableWallIntervals({ wall, band: { yMin: 0, yMax: 2134 } })).toEqual([
      [0, 1000],
      [2500, 5000],
    ]);
  });
});

describe("planning asset catalog", () => {
  it("keeps SYSTEM + own-org active definitions only", () => {
    const records = [
      record({ id: "sys", name: "Sofa", scope: "system", orgId: null }),
      record({ id: "own", name: "Chair", scope: "org", orgId: ORG }),
      record({ id: "other", name: "Their Sofa", scope: "org", orgId: "org-2" }),
      record({ id: "arch", name: "Old Sofa", active: false }),
      record({ id: "pend", name: "Pendant", placement: { ceilingMounted: true } }),
      record({ id: "bad", name: "Broken", widthMm: 0 }),
    ];
    const cat = buildPlanningAssetCatalog({ records, orgId: ORG });
    expect(cat.entries.map((e) => e.id).sort()).toEqual(["own", "sys"]);
    expect(Object.fromEntries(cat.excluded.map((e) => [e.id, e.reason]))).toEqual({
      other: "not_visible",
      arch: "archived",
      pend: "unsupported_mount",
      bad: "invalid_dimensions",
    });
  });

  it("derives semantic kinds from existing metadata", () => {
    const k = (name: string, extra: Partial<Parameters<typeof record>[0]> = {}) =>
      derivePlanningAssetKind(record({ id: "x", name, ...extra }));
    expect(k("Velvet Sectional")).toBe("sofa");
    expect(k("Walnut Coffee Table")).toBe("coffee_table");
    expect(k("Dining Table 6 Seat")).toBe("dining_table");
    expect(k("Counter Stool")).toBe("stool");
    expect(k("Samsung Refrigerator", { category: "appliance" })).toBe("refrigerator");
    expect(k("Bosch Dishwasher", { category: "appliance" })).toBe("dishwasher");
    expect(k("LG Front Load Washer", { category: "appliance" })).toBe("washer");
    expect(k("Range Hood", { category: "appliance" })).toBe("hood");
    expect(k("Thing", { category: "plant" })).toBe("plant");
    expect(k("Mystery", { tags: ["sofa"] })).toBe("sofa");
    expect(k("Mystery", { category: "electronics" })).toBe("electronics");
    expect(k("Mystery", { metadata: { planning: { kind: "tv" } } })).toBe("tv");
  });

  it("derives mount capability from placement flags", () => {
    expect(derivePlanningAssetMount({ placement: null })).toBe("floor");
    expect(derivePlanningAssetMount({ placement: { wallMounted: true } })).toBe("wall");
    expect(derivePlanningAssetMount({ placement: { floorMounted: true, wallMounted: true } })).toBe("floor");
    expect(derivePlanningAssetMount({ placement: { countertopMounted: true } })).toBeNull();
  });

  it("rugs and collision-disabled assets are flat", () => {
    const cat = buildPlanningAssetCatalog({
      records: [record({ id: "r", name: "Wool Rug", category: "rug" }), record({ id: "m", name: "Mat", collision: { enabled: false } })],
      orgId: ORG,
    });
    expect(cat.entries.every((e) => e.flat)).toBe(true);
  });

  it("caps per kind and total, ranks prompt-mentioned kinds first, never trims required ids", () => {
    const records = [
      ...Array.from({ length: 10 }, (_, i) => record({ id: `chair-${i}`, name: `Chair ${i}` })),
      record({ id: "sofa", name: "Sofa" }),
    ];
    const cat = buildPlanningAssetCatalog({ records, orgId: ORG, prompt: "add a sofa", maxPerKind: 3, requiredIds: ["chair-9"] });
    expect(cat.entries[0]!.id).toBe("sofa");
    expect(cat.entries.filter((e) => e.kind === "chair").map((e) => e.id)).toEqual(["chair-0", "chair-1", "chair-2", "chair-9"]);
    expect(cat.omittedCount).toBe(6);
  });

  it("model catalog projection never includes storage keys or URLs", () => {
    const json = JSON.stringify(serializeCatalogForModel(CATALOG));
    expect(json).not.toMatch(/assetKey|url|glb|thumbnail|provenance/i);
    expect(json).toContain("def-sofa");
  });

  it("user message embeds the request, the room and the catalog", () => {
    const msg = buildRoomDesignUserMessage({ prompt: "Design a living room", context: context(legacyRoom()), catalog: CATALOG });
    expect(msg).toContain("Design a living room");
    expect(msg).toContain("wall:north");
    expect(msg).toContain("def-coffee");
    expect(msg).toContain("The room is empty");
  });
});
