import type { Vec2Mm, WallDefinition } from "./types";
import { getWallFrame } from "./wall-math";
import { polygonSignedArea2 } from "./polygon";

// 3D interior-view wall visibility — VISUALIZATION ONLY. Never mutates
// architecture and has no effect on placement, exports or manufacturing.
//
// Geometric rule (no wall names, works for custom rooms): a wall OCCLUDES
// the interior when the camera is on the wall's EXTERIOR side, i.e. outside
// the half-plane bounded by the wall line on its inward-normal side. For a
// convex room this is exact; for concave rooms it's conservative (a notch
// wall facing away from the camera may fade even if it hides little),
// which is the safe direction for an editing view.

export type WallVisibilityMode = "auto" | "all" | "hide-occluding";
export type WallVisibilityState = "visible" | "faded" | "hidden";

export const WALL_VISIBILITY_MODES: ReadonlyArray<{ id: WallVisibilityMode; label: string }> = [
  { id: "auto", label: "Auto (fade walls in front)" },
  { id: "all", label: "All walls" },
  { id: "hide-occluding", label: "Hide walls in front" },
];

/** +1 when wall normals already point inward (CCW footprint), −1 when the
 *  wall list is clockwise. Open/degenerate lists fall back to the
 *  centroid side of each wall (see `wallInwardSign`). */
function footprintSign(walls: WallDefinition[]): number | null {
  if (walls.length < 3) return null;
  const s = polygonSignedArea2({ pointsMm: walls.map((w) => w.startMm) });
  if (Math.abs(s) < 1e-6) return null;
  return s > 0 ? 1 : -1;
}

function centroid(walls: WallDefinition[]): Vec2Mm {
  let x = 0;
  let z = 0;
  for (const w of walls) {
    x += w.startMm.x + w.endMm.x;
    z += w.startMm.z + w.endMm.z;
  }
  const n = Math.max(1, walls.length * 2);
  return { x: x / n, z: z / n };
}

/** Signed distance of the camera from the wall line, positive on the
 *  room (interior) side. */
export function cameraSideOfWall(
  wall: WallDefinition,
  cameraMm: Vec2Mm,
  walls: WallDefinition[],
): number {
  const f = getWallFrame(wall);
  let sign = footprintSign(walls);
  if (sign === null) {
    const c = centroid(walls);
    const mid = { x: (wall.startMm.x + wall.endMm.x) / 2, z: (wall.startMm.z + wall.endMm.z) / 2 };
    sign = (c.x - mid.x) * f.normal.x + (c.z - mid.z) * f.normal.z >= 0 ? 1 : -1;
  }
  return sign * ((cameraMm.x - wall.startMm.x) * f.normal.x + (cameraMm.z - wall.startMm.z) * f.normal.z);
}

export function isWallOccludingView(
  wall: WallDefinition,
  cameraMm: Vec2Mm,
  walls: WallDefinition[],
  marginMm = 1,
): boolean {
  return cameraSideOfWall(wall, cameraMm, walls) < -marginMm;
}

export function computeWallVisibility(input: {
  walls: WallDefinition[];
  cameraMm: Vec2Mm;
  mode: WallVisibilityMode;
  /** Walls that must stay visible (e.g. the wall being edited). */
  keepVisibleWallIds?: Iterable<string>;
}): Record<string, WallVisibilityState> {
  const keep = new Set(input.keepVisibleWallIds ?? []);
  const out: Record<string, WallVisibilityState> = {};
  for (const wall of input.walls) {
    if (input.mode === "all" || keep.has(wall.id)) {
      out[wall.id] = "visible";
      continue;
    }
    const occluding = isWallOccludingView(wall, input.cameraMm, input.walls);
    out[wall.id] = occluding ? (input.mode === "auto" ? "faded" : "hidden") : "visible";
  }
  return out;
}
