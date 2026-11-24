import type { Cabinet } from "../../types/cabinet";
import type { Room } from "../../types/project";
import type { RoomArchitecture, Vec2Mm, WallDefinition, WallOpening } from "../architecture/types";
import { getRoomArchitecture, isLegacyRoomArchitecture } from "../architecture/metadata-adapter";
import { getWallFrame } from "../architecture/wall-math";
import { resolveWithWall } from "../architecture/wall-attachment-resolver";
import { getCabinetWallPlacement } from "../cabinets/wall-placement";
import type { SceneAssetInstance } from "../sceneAssets/scene-asset-instance";
import type { SceneAssetCategory } from "../sceneAssets/scene-asset-category";
import { isWallAttached } from "../sceneAssets/instance-placement";
import { getRoomType, type RoomType } from "../sceneAssets/room-type";
import { PLANNING_BANDS, resolvePlanningClearances, type PlanningBand, type PlanningClearances } from "./config";
import {
  assetFacing,
  footprintFromMinCorner,
  footprintFromTransform,
  footprintFromWallLocal,
  polygonArea,
  polygonCentroid,
  type Footprint,
} from "./geometry";
import { bandsOverlap, getUsableWallIntervals, roundInterval, type Interval } from "./wall-intervals";

// RoomPlanningContext — the CURRENT room, as the planner and the model see it.
//
// Built from `getRoomArchitecture(room)` so custom walls (L / U / angled /
// arbitrary ids) are emitted exactly as authored; legacy rooms get the
// deterministic rectangle (wall:south/east/north/west). The model is never
// asked to infer the room from width/depth.
//
// Pure: callers (API route, web preview) supply already-loaded rows.

export const ROOM_PLANNING_CONTEXT_SCHEMA_VERSION = "1.0" as const;

export interface PlanningOpening {
  id: string;
  type: WallOpening["type"];
  offsetMm: number;
  widthMm: number;
  heightMm: number;
  sillHeightMm: number;
  hingeSide?: "left" | "right";
  swingDirection?: "inward" | "outward";
}

export type CompassSide = "north" | "north-east" | "east" | "south-east" | "south" | "south-west" | "west" | "north-west";

export interface PlanningWall {
  id: string;
  /** Human label ("Wall 1") — the model must still reference `id`. */
  label: string;
  /** Which side of the room the wall sits on (+Z = north, +X = east). */
  side: CompassSide;
  lengthMm: number;
  heightMm: number;
  thicknessMm: number;
  angleDeg: number;
  startMm: Vec2Mm;
  endMm: Vec2Mm;
  /** Unit vector pointing from the wall into the room. */
  inwardNormal: Vec2Mm;
  openings: PlanningOpening[];
  /** Free wall-local X spans per vertical band, after subtracting openings
   *  (+ side clearance) and EXISTING cabinets in that band. */
  usableIntervalsMm: Record<PlanningBand, Interval[]>;
}

export interface ExistingPlanningCabinet {
  id: string;
  name: string;
  type: Cabinet["type"];
  wallId?: string;
  offsetMm?: number;
  widthMm: number;
  heightMm: number;
  depthMm: number;
  elevationMm: number;
  footprint: Footprint;
  facing: Vec2Mm;
}

export interface ExistingPlanningAsset {
  id: string;
  assetDefinitionId: string;
  name: string;
  category: SceneAssetCategory | "unknown";
  flat: boolean;
  wallId?: string;
  rotationYDeg: number;
  footprint: Footprint;
  facing: Vec2Mm;
}

export interface RoomPlanningContext {
  schemaVersion: typeof ROOM_PLANNING_CONTEXT_SCHEMA_VERSION;
  room: {
    id: string;
    name: string;
    roomType: RoomType;
    heightMm: number;
    /** False when the room still uses the derived legacy rectangle. */
    customShape: boolean;
    boundsMm: { minX: number; minZ: number; maxX: number; maxZ: number };
    centroidMm: Vec2Mm;
    floorPolygonMm: Vec2Mm[];
    floorAreaM2: number;
  };
  architecture: RoomArchitecture;
  walls: PlanningWall[];
  existing: {
    cabinets: ExistingPlanningCabinet[];
    sceneAssets: ExistingPlanningAsset[];
  };
}

export interface ExistingAssetDefinitionInfo {
  id: string;
  name: string;
  category: SceneAssetCategory;
  widthMm: number;
  heightMm: number;
  depthMm: number;
  flat?: boolean;
}

const COMPASS: CompassSide[] = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];

/** Compass side of a wall from its OUTWARD normal (+Z = north, +X = east). */
export function wallCompassSide(wall: Pick<WallDefinition, "startMm" | "endMm">): CompassSide {
  const n = getWallFrame(wall).normal;
  const bearing = (Math.atan2(-n.x, -n.z) * 180) / Math.PI; // outward = -normal
  const idx = Math.round(((bearing + 360) % 360) / 45) % 8;
  return COMPASS[idx] ?? "north";
}

function planningOpening(o: WallOpening): PlanningOpening {
  return {
    id: o.id,
    type: o.type,
    offsetMm: o.offsetMm,
    widthMm: o.widthMm,
    heightMm: o.heightMm,
    sillHeightMm: o.type === "door" ? 0 : o.type === "window" ? o.sillHeightMm : (o.sillHeightMm ?? 0),
    ...(o.type === "door" && o.hingeSide ? { hingeSide: o.hingeSide } : {}),
    ...(o.type === "door" && o.swingDirection ? { swingDirection: o.swingDirection } : {}),
  };
}

function existingCabinet(
  cab: Pick<Cabinet, "id" | "name" | "type" | "width" | "height" | "depth" | "posX" | "posY" | "posZ" | "parameters">,
  wallsById: Map<string, WallDefinition>,
): ExistingPlanningCabinet {
  const width = Number(cab.width);
  const height = Number(cab.height);
  const depth = Number(cab.depth);
  const placement = getCabinetWallPlacement(cab);
  const wall = placement ? wallsById.get(placement.wallId) : undefined;
  if (placement && wall) {
    return {
      id: cab.id,
      name: cab.name,
      type: cab.type,
      wallId: wall.id,
      offsetMm: placement.offsetMm,
      widthMm: width,
      heightMm: height,
      depthMm: depth,
      elevationMm: placement.baseElevationMm,
      footprint: footprintFromWallLocal(wall, {
        x0: placement.offsetMm,
        x1: placement.offsetMm + width,
        z0: 0,
        z1: depth,
        y0: placement.baseElevationMm,
        y1: placement.baseElevationMm + height,
      }),
      facing: getWallFrame(wall).normal,
    };
  }
  return {
    id: cab.id,
    name: cab.name,
    type: cab.type,
    widthMm: width,
    heightMm: height,
    depthMm: depth,
    elevationMm: Number(cab.posY),
    footprint: footprintFromMinCorner({
      posX: Number(cab.posX),
      posY: Number(cab.posY),
      posZ: Number(cab.posZ),
      width,
      depth,
      height,
    }),
    facing: { x: 0, z: 1 },
  };
}

function existingAsset(
  instance: Pick<SceneAssetInstance, "id" | "assetDefinitionId" | "positionMm" | "rotationDeg" | "placement"> & {
    scale?: SceneAssetInstance["scale"];
  },
  definition: ExistingAssetDefinitionInfo | undefined,
  wallsById: Map<string, WallDefinition>,
): ExistingPlanningAsset {
  const scale = instance.scale ?? { x: 1, y: 1, z: 1 };
  // Unknown definition: keep a small conservative marker so the planner
  // still avoids the spot instead of ignoring the object.
  const dims = definition
    ? {
        widthMm: definition.widthMm * scale.x,
        heightMm: definition.heightMm * scale.y,
        depthMm: definition.depthMm * scale.z,
      }
    : { widthMm: 300, heightMm: 300, depthMm: 300 };

  let position = instance.positionMm;
  let rotationYDeg = instance.rotationDeg.y;
  let wallId: string | undefined;
  if (isWallAttached(instance.placement)) {
    const wall = wallsById.get(instance.placement.wall.wallId);
    if (wall) {
      const resolved = resolveWithWall({
        attachment: instance.placement.wall,
        definition: { dimensionsMm: dims },
        wall,
      });
      position = resolved.positionMm;
      rotationYDeg = resolved.rotationDeg.y;
      wallId = wall.id;
    }
  }
  return {
    id: instance.id,
    assetDefinitionId: instance.assetDefinitionId,
    name: definition?.name ?? "Scene asset",
    category: definition?.category ?? "unknown",
    flat: definition?.flat ?? definition?.category === "rug",
    ...(wallId ? { wallId } : {}),
    rotationYDeg,
    footprint: footprintFromTransform({ position, rotationYDeg, ...dims }),
    facing: assetFacing(rotationYDeg),
  };
}

export function buildRoomPlanningContext(input: {
  room: Pick<Room, "id" | "name" | "metadata" | "width" | "height" | "depth">;
  cabinets: readonly Pick<
    Cabinet,
    "id" | "name" | "type" | "width" | "height" | "depth" | "posX" | "posY" | "posZ" | "parameters"
  >[];
  sceneAssets: readonly (Pick<SceneAssetInstance, "id" | "assetDefinitionId" | "positionMm" | "rotationDeg" | "placement"> & {
    scale?: SceneAssetInstance["scale"];
  })[];
  assetDefinitions: readonly ExistingAssetDefinitionInfo[];
  clearances?: Partial<PlanningClearances>;
}): RoomPlanningContext {
  const cfg = resolvePlanningClearances(input.clearances);
  const roomDims = {
    metadata: input.room.metadata ?? null,
    width: Number(input.room.width),
    height: Number(input.room.height),
    depth: Number(input.room.depth),
  };
  const architecture = getRoomArchitecture(roomDims);
  const wallsById = new Map(architecture.walls.map((w) => [w.id, w]));
  const defsById = new Map(input.assetDefinitions.map((d) => [d.id, d]));

  const cabinets = input.cabinets.map((c) => existingCabinet(c, wallsById));
  const sceneAssets = input.sceneAssets.map((i) => existingAsset(i, defsById.get(i.assetDefinitionId), wallsById));

  const polygon = architecture.walls.map((w) => ({ x: w.startMm.x, z: w.startMm.z }));
  const xs = polygon.map((p) => p.x);
  const zs = polygon.map((p) => p.z);
  const bounds =
    polygon.length > 0
      ? { minX: Math.min(...xs), minZ: Math.min(...zs), maxX: Math.max(...xs), maxZ: Math.max(...zs) }
      : { minX: 0, minZ: 0, maxX: roomDims.width, maxZ: roomDims.depth };
  const heightMm = Math.max(roomDims.height || 0, ...architecture.walls.map((w) => w.heightMm));

  const walls: PlanningWall[] = architecture.walls.map((wall, index) => {
    const frame = getWallFrame(wall);
    const usable = {} as Record<PlanningBand, Interval[]>;
    for (const band of Object.keys(PLANNING_BANDS) as PlanningBand[]) {
      const b = { yMin: PLANNING_BANDS[band].yMin, yMax: Math.min(PLANNING_BANDS[band].yMax, wall.heightMm) };
      const occupied: Interval[] = cabinets
        .filter((c) => c.wallId === wall.id && c.offsetMm !== undefined)
        .filter((c) => bandsOverlap({ yMin: c.elevationMm, yMax: c.elevationMm + c.heightMm }, b))
        .map((c) => [c.offsetMm!, c.offsetMm! + c.widthMm]);
      usable[band] =
        b.yMax <= b.yMin
          ? []
          : getUsableWallIntervals({
              wall,
              band: b,
              sideClearanceMm: cfg.openingSideClearanceMm,
              extraBlocked: occupied,
              minLengthMm: 150,
            }).map(roundInterval);
    }
    return {
      id: wall.id,
      label: `Wall ${index + 1}`,
      side: wallCompassSide(wall),
      lengthMm: Math.round(frame.lengthMm),
      heightMm: wall.heightMm,
      thicknessMm: wall.thicknessMm,
      angleDeg: Math.round((frame.angleRad * 180) / Math.PI),
      startMm: { ...wall.startMm },
      endMm: { ...wall.endMm },
      inwardNormal: { x: round3(frame.normal.x), z: round3(frame.normal.z) },
      openings: wall.openings.map(planningOpening),
      usableIntervalsMm: usable,
    };
  });

  return {
    schemaVersion: ROOM_PLANNING_CONTEXT_SCHEMA_VERSION,
    room: {
      id: input.room.id,
      name: input.room.name,
      roomType: getRoomType({ metadata: input.room.metadata ?? null }),
      heightMm,
      customShape: !isLegacyRoomArchitecture({ metadata: input.room.metadata ?? null }),
      boundsMm: bounds,
      centroidMm: polygon.length >= 3 ? roundPoint(polygonCentroid(polygon)) : {
        x: (bounds.minX + bounds.maxX) / 2,
        z: (bounds.minZ + bounds.maxZ) / 2,
      },
      floorPolygonMm: polygon,
      floorAreaM2: Math.round((polygonArea(polygon) / 1e6) * 10) / 10,
    },
    architecture,
    walls,
    existing: { cabinets, sceneAssets },
  };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function roundPoint(p: Vec2Mm): Vec2Mm {
  return { x: Math.round(p.x), z: Math.round(p.z) };
}

/** True when the room has no cabinets and no scene assets. */
export function isPlanningContextEmpty(ctx: RoomPlanningContext): boolean {
  return ctx.existing.cabinets.length === 0 && ctx.existing.sceneAssets.length === 0;
}

/**
 * Compact, rounded projection for the MODEL prompt. Drops the raw
 * architecture and footprint math; keeps wall ids, openings, usable
 * intervals, and approximate existing-content positions.
 */
export function serializeContextForModel(ctx: RoomPlanningContext): Record<string, unknown> {
  return {
    room: {
      name: ctx.room.name,
      roomType: ctx.room.roomType,
      heightMm: Math.round(ctx.room.heightMm),
      customShape: ctx.room.customShape,
      boundsMm: mapValues(ctx.room.boundsMm, Math.round),
      centerMm: ctx.room.centroidMm,
      floorPolygonMm: ctx.room.floorPolygonMm.map(roundPoint),
      floorAreaM2: ctx.room.floorAreaM2,
      axes: "+X = east, +Z = north, Y = up; mm",
    },
    walls: ctx.walls.map((w) => ({
      id: w.id,
      label: w.label,
      side: w.side,
      lengthMm: w.lengthMm,
      heightMm: Math.round(w.heightMm),
      startMm: roundPoint(w.startMm),
      endMm: roundPoint(w.endMm),
      inwardNormal: w.inwardNormal,
      openings: w.openings.map((o) => ({
        id: o.id,
        type: o.type,
        offsetMm: Math.round(o.offsetMm),
        widthMm: Math.round(o.widthMm),
        heightMm: Math.round(o.heightMm),
        ...(o.type !== "door" ? { sillHeightMm: Math.round(o.sillHeightMm) } : {}),
        ...(o.swingDirection ? { swing: o.swingDirection } : {}),
      })),
      usableIntervalsMm: w.usableIntervalsMm,
    })),
    existingCabinets: ctx.existing.cabinets.map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type,
      ...(c.wallId ? { wallId: c.wallId, offsetMm: Math.round(c.offsetMm ?? 0) } : { centerMm: roundPoint(c.footprint.center) }),
      widthMm: Math.round(c.widthMm),
      depthMm: Math.round(c.depthMm),
      heightMm: Math.round(c.heightMm),
      elevationMm: Math.round(c.elevationMm),
    })),
    existingSceneAssets: ctx.existing.sceneAssets.map((a) => ({
      id: a.id,
      name: a.name,
      category: a.category,
      centerMm: roundPoint(a.footprint.center),
      ...(a.wallId ? { wallId: a.wallId } : {}),
    })),
  };
}

function mapValues<T extends Record<string, number>>(obj: T, fn: (n: number) => number): T {
  const out = {} as Record<string, number>;
  for (const [k, v] of Object.entries(obj)) out[k] = fn(v);
  return out as T;
}
