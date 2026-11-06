import type { RoomArchitecture, Vec2Mm, WallDefinition } from "./types";
import { ROOM_ARCHITECTURE_SCHEMA_VERSION } from "./types";
import { polygonSignedArea2 } from "./polygon";
import {
  MIN_WALL_LENGTH_MM,
  nextCustomWallId,
  replaceWalls,
  type ArchitectureEditResult,
  type WallReference,
} from "./editing";

// Connected wall drawing — a pure state machine shared by the 2D plan and
// the 3D draw tool.
//
//   click 1   → chain started (no wall yet)
//   click 2.. → each click adds a wall from the previous point
//   click within `closeRadiusMm` of the first point (≥ 3 points)
//             → closes EXACTLY on the first point
//   Enter     → finish an open chain (caller commits)
//   Escape    → caller discards the chain; architecture untouched
//
// Points closer than MIN_WALL_LENGTH_MM to the previous point are ignored,
// so the chain never contains a zero-length wall.

export interface DrawChain {
  points: Vec2Mm[];
  closed: boolean;
}

export const EMPTY_DRAW_CHAIN: DrawChain = { points: [], closed: false };

export type DrawChainEvent = "started" | "added" | "closed" | "ignored";

export function addDrawChainPoint(
  chain: DrawChain,
  pointMm: Vec2Mm,
  options: { closeRadiusMm: number },
): { chain: DrawChain; event: DrawChainEvent } {
  if (chain.closed) return { chain, event: "ignored" };
  const p = { x: pointMm.x, z: pointMm.z };
  if (chain.points.length === 0) return { chain: { points: [p], closed: false }, event: "started" };

  const first = chain.points[0]!;
  const last = chain.points[chain.points.length - 1]!;
  const dFirst = Math.hypot(p.x - first.x, p.z - first.z);
  if (chain.points.length >= 3 && dFirst <= Math.max(options.closeRadiusMm, MIN_WALL_LENGTH_MM)) {
    return { chain: { points: chain.points, closed: true }, event: "closed" };
  }
  if (Math.hypot(p.x - last.x, p.z - last.z) < MIN_WALL_LENGTH_MM) {
    return { chain, event: "ignored" };
  }
  // A 2-point chain can't close; a click back on the start would only
  // create a wall doubling back on itself.
  if (chain.points.length < 3 && dFirst < MIN_WALL_LENGTH_MM) return { chain, event: "ignored" };
  return { chain: { points: [...chain.points, p], closed: false }, event: "added" };
}

/** Number of walls the chain would create. */
export function drawChainWallCount(chain: DrawChain): number {
  const n = chain.points.length;
  if (n < 2) return 0;
  return chain.closed ? n : n - 1;
}

export interface DrawChainWallOptions {
  heightMm: number;
  thicknessMm: number;
  /** Ids that must not be reused (existing / about-to-be-replaced walls). */
  reservedIds?: Iterable<string>;
  /** Reverse a CLOSED clockwise chain so inward normals point into the
   *  room. Only safe for brand-new walls (outline mode). */
  normalizeWinding?: boolean;
}

export function drawChainToWalls(chain: DrawChain, options: DrawChainWallOptions): WallDefinition[] {
  let pts = chain.points.map((p) => ({ x: p.x, z: p.z }));
  if (pts.length < 2) return [];
  if (chain.closed && options.normalizeWinding && pts.length >= 3) {
    if (polygonSignedArea2({ pointsMm: pts }) < 0) pts = [pts[0]!, ...pts.slice(1).reverse()];
  }
  const segs: Array<[Vec2Mm, Vec2Mm]> = [];
  for (let i = 0; i < pts.length - 1; i++) segs.push([pts[i]!, pts[i + 1]!]);
  if (chain.closed) segs.push([pts[pts.length - 1]!, pts[0]!]);

  const reserved = new Set(options.reservedIds ?? []);
  const scratch: RoomArchitecture = { schemaVersion: ROOM_ARCHITECTURE_SCHEMA_VERSION, walls: [] };
  return segs.map(([a, b]) => {
    const id = nextCustomWallId(scratch, reserved);
    reserved.add(id);
    const wall: WallDefinition = {
      id,
      startMm: { ...a },
      endMm: { ...b },
      heightMm: options.heightMm,
      thicknessMm: options.thicknessMm,
      openings: [],
    };
    scratch.walls.push(wall);
    return wall;
  });
}

export type DrawChainMode = "append" | "outline";

/**
 * Applies a finished chain.
 *   · "append"  — chain walls are added after the existing walls.
 *   · "outline" — the chain REPLACES every wall (a new room outline);
 *     refused when a removed wall is still referenced. Closed outlines
 *     are normalised to counter-clockwise.
 */
export function commitDrawChain(
  architecture: RoomArchitecture,
  chain: DrawChain,
  mode: DrawChainMode,
  template: { heightMm: number; thicknessMm: number },
  references: WallReference[] = [],
): ArchitectureEditResult {
  if (drawChainWallCount(chain) === 0) {
    return { ok: false, code: "EMPTY_CHAIN", message: "Click at least two points to draw a wall." };
  }
  const walls = drawChainToWalls(chain, {
    ...template,
    reservedIds: architecture.walls.map((w) => w.id),
    normalizeWinding: mode === "outline",
  });
  if (mode === "outline") return replaceWalls(architecture, walls, references);
  return {
    ok: true,
    architecture: {
      ...architecture,
      schemaVersion: ROOM_ARCHITECTURE_SCHEMA_VERSION,
      walls: [...architecture.walls, ...walls],
    },
  };
}
