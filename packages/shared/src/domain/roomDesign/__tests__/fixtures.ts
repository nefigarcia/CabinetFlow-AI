import type { Cabinet } from "../../../types/cabinet";
import type { Room } from "../../../types/project";
import type { RoomArchitecture, WallOpening } from "../../architecture/types";
import { deriveDefaultRoomArchitecture } from "../../architecture/legacy-adapter";
import type { PlanningAssetEntry, PlanningAssetSource } from "../asset-catalog";
import { buildRoomPlanningContext, type RoomPlanningContext } from "../context";
import { parseRoomDesignPlan, type RoomDesignPlan, type RoomDesignPlanInput } from "../schema";

export const ORG = "org-1";

export function legacyRoom(width = 5000, depth = 4000, height = 2400): Room {
  return {
    id: "room-1",
    projectId: "proj-1",
    orgId: ORG,
    name: "Kitchen",
    width,
    height,
    depth,
    metadata: null,
    createdAt: "",
    updatedAt: "",
  };
}

export function roomWithArchitecture(architecture: RoomArchitecture, name = "Room"): Room {
  return { ...legacyRoom(), name, metadata: { architecture } };
}

/** Legacy 5000×4000 rectangle with openings added to named walls. */
export function rectWithOpenings(openings: Partial<Record<"south" | "east" | "north" | "west", WallOpening[]>>): Room {
  const arch = deriveDefaultRoomArchitecture({ width: 5000, height: 2400, depth: 4000 });
  for (const w of arch.walls) {
    const side = w.id.replace("wall:", "") as "south" | "east" | "north" | "west";
    w.openings = openings[side] ?? [];
  }
  return roomWithArchitecture(arch, "Kitchen");
}

/** L-shaped room (6000 × 5000 with a 3000 × 2000 notch at the north-east). */
export function lShapedRoom(): Room {
  const pts = [
    { x: 0, z: 0 },
    { x: 6000, z: 0 },
    { x: 6000, z: 3000 },
    { x: 3000, z: 3000 },
    { x: 3000, z: 5000 },
    { x: 0, z: 5000 },
  ];
  const arch: RoomArchitecture = {
    schemaVersion: "1.0",
    walls: pts.map((p, i) => ({
      id: `wall:custom:${i + 1}`,
      startMm: p,
      endMm: pts[(i + 1) % pts.length]!,
      heightMm: 2700,
      thicknessMm: 120,
      openings: [],
    })),
  };
  return roomWithArchitecture(arch, "L Room");
}

export const door = (id: string, offsetMm: number, widthMm = 900): WallOpening => ({
  id,
  type: "door",
  offsetMm,
  widthMm,
  heightMm: 2032,
});

export const window_ = (id: string, offsetMm: number, widthMm = 1200, sillHeightMm = 1000): WallOpening => ({
  id,
  type: "window",
  offsetMm,
  widthMm,
  heightMm: 1000,
  sillHeightMm,
});

export function context(
  room: Room,
  opts: {
    cabinets?: Cabinet[];
    sceneAssets?: Parameters<typeof buildRoomPlanningContext>[0]["sceneAssets"];
    assetDefinitions?: Parameters<typeof buildRoomPlanningContext>[0]["assetDefinitions"];
  } = {},
): RoomPlanningContext {
  return buildRoomPlanningContext({
    room,
    cabinets: opts.cabinets ?? [],
    sceneAssets: opts.sceneAssets ?? [],
    assetDefinitions: opts.assetDefinitions ?? [],
  });
}

export function record(over: Partial<PlanningAssetSource> & Pick<PlanningAssetSource, "id" | "name">): PlanningAssetSource {
  return {
    scope: "system",
    orgId: null,
    description: null,
    category: "furniture",
    widthMm: 1000,
    heightMm: 800,
    depthMm: 800,
    placement: null,
    collision: null,
    tags: [],
    active: true,
    metadata: null,
    ...over,
  };
}

export function entry(over: Partial<PlanningAssetEntry> & Pick<PlanningAssetEntry, "id" | "name">): PlanningAssetEntry {
  return {
    category: "furniture",
    kind: "furniture",
    mount: "floor",
    flat: false,
    widthMm: 1000,
    depthMm: 800,
    heightMm: 800,
    ...over,
  };
}

export const SOFA = entry({ id: "def-sofa", name: "Modern 3 Seat Sofa", kind: "sofa", widthMm: 2200, depthMm: 920, heightMm: 840 });
export const COFFEE = entry({ id: "def-coffee", name: "Oak Coffee Table", kind: "coffee_table", widthMm: 1200, depthMm: 600, heightMm: 420 });
export const SIDE = entry({ id: "def-side", name: "Side Table", kind: "side_table", widthMm: 500, depthMm: 500, heightMm: 550 });
export const RUG = entry({ id: "def-rug", name: "Large Rug", category: "rug", kind: "rug", flat: true, widthMm: 2400, depthMm: 1700, heightMm: 10 });
export const PLANT = entry({ id: "def-plant", name: "Fiddle Leaf Plant", category: "plant", kind: "plant", widthMm: 450, depthMm: 450, heightMm: 1500 });
export const FRIDGE = entry({ id: "def-fridge", name: "36 in Refrigerator", category: "appliance", kind: "refrigerator", widthMm: 910, depthMm: 760, heightMm: 1780 });
export const ART = entry({ id: "def-art", name: "Abstract Painting", category: "decor", kind: "wall_decor", mount: "wall", widthMm: 1000, depthMm: 40, heightMm: 700 });
export const WASHER = entry({ id: "def-washer", name: "Front Load Washer", category: "appliance", kind: "washer", widthMm: 686, depthMm: 760, heightMm: 990 });

export const CATALOG: PlanningAssetEntry[] = [SOFA, COFFEE, SIDE, RUG, PLANT, FRIDGE, ART, WASHER];

export function plan(over: Partial<RoomDesignPlanInput> = {}): RoomDesignPlan {
  const parsed = parseRoomDesignPlan({
    schemaVersion: "1.0",
    concept: "Test concept",
    roomType: "kitchen",
    primaryFinish: "light_oak",
    cabinets: [],
    sceneAssets: [],
    unavailableAssets: [],
    designNotes: [],
    ...over,
  });
  if (!parsed.ok) throw new Error(parsed.issues.join("; "));
  return parsed.plan;
}

export function cabinetRow(over: Partial<Cabinet> & Pick<Cabinet, "id">): Cabinet {
  return {
    roomId: "room-1",
    orgId: ORG,
    type: "base",
    name: "Existing Base",
    width: 600,
    height: 876,
    depth: 610,
    posX: 0,
    posY: 0,
    posZ: 0,
    parameters: {},
    materialId: null,
    parts: [],
    createdAt: "",
    updatedAt: "",
    ...over,
  };
}
