import type { Vec2Mm, WallDefinition } from "../architecture/types";
import { getWallFrame, wallLocalToWorld } from "../architecture/wall-math";
import { pointInPolygon, type FloorPolygon } from "../architecture/polygon";

// Planner geometry — oriented floor footprints in millimeters.
//
// A Footprint is an oriented rectangle on the floor plan (XZ) plus a
// vertical band (Y). Unlike the scene-asset AABB helpers this keeps the
// orientation, so cabinets on angled walls and rotated furniture are
// tested exactly (separating-axis test) instead of by a conservative box.

export interface Footprint {
  center: Vec2Mm;
  /** Unit vector of the footprint's local X (width) axis. */
  ux: Vec2Mm;
  /** Unit vector of the footprint's local Z (depth) axis. */
  uz: Vec2Mm;
  halfW: number;
  halfD: number;
  yMin: number;
  yMax: number;
}

const DEG = Math.PI / 180;

export function dot(a: Vec2Mm, b: Vec2Mm): number {
  return a.x * b.x + a.z * b.z;
}

export function add(a: Vec2Mm, b: Vec2Mm, s = 1): Vec2Mm {
  return { x: a.x + b.x * s, z: a.z + b.z * s };
}

export function normalize(v: Vec2Mm): Vec2Mm {
  const len = Math.hypot(v.x, v.z);
  return len === 0 ? { x: 0, z: 1 } : { x: v.x / len, z: v.z / len };
}

/** Footprint of an asset whose transform is bottom-center + Y rotation
 *  (scene-asset convention; matches `getSceneAssetAabb`'s rotation). */
export function footprintFromTransform(input: {
  position: { x: number; y: number; z: number };
  rotationYDeg: number;
  widthMm: number;
  depthMm: number;
  heightMm: number;
}): Footprint {
  const t = input.rotationYDeg * DEG;
  const c = Math.cos(t);
  const s = Math.sin(t);
  return {
    center: { x: input.position.x, z: input.position.z },
    ux: { x: c, z: -s },
    uz: { x: s, z: c },
    halfW: input.widthMm / 2,
    halfD: input.depthMm / 2,
    yMin: input.position.y,
    yMax: input.position.y + input.heightMm,
  };
}

/** Footprint of a wall-local rectangle [x0,x1] × [z0,z1] × [y0,y1]. */
export function footprintFromWallLocal(
  wall: Pick<WallDefinition, "startMm" | "endMm">,
  box: { x0: number; x1: number; z0: number; z1: number; y0: number; y1: number },
): Footprint {
  const frame = getWallFrame(wall);
  const c = wallLocalToWorld(frame, {
    xMm: (box.x0 + box.x1) / 2,
    yMm: 0,
    zMm: (box.z0 + box.z1) / 2,
  });
  return {
    center: { x: c.x, z: c.z },
    ux: frame.tangent,
    uz: frame.normal,
    halfW: Math.abs(box.x1 - box.x0) / 2,
    halfD: Math.abs(box.z1 - box.z0) / 2,
    yMin: Math.min(box.y0, box.y1),
    yMax: Math.max(box.y0, box.y1),
  };
}

/** Axis-aligned footprint from a min corner (free cabinet convention:
 *  posX/posZ = back-left corner, width along +X, depth along +Z). */
export function footprintFromMinCorner(input: {
  posX: number;
  posY: number;
  posZ: number;
  width: number;
  depth: number;
  height: number;
}): Footprint {
  return {
    center: { x: input.posX + input.width / 2, z: input.posZ + input.depth / 2 },
    ux: { x: 1, z: 0 },
    uz: { x: 0, z: 1 },
    halfW: input.width / 2,
    halfD: input.depth / 2,
    yMin: input.posY,
    yMax: input.posY + input.height,
  };
}

export function footprintCorners(f: Footprint): Vec2Mm[] {
  const out: Vec2Mm[] = [];
  for (const [sw, sd] of [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ] as const) {
    out.push({
      x: f.center.x + f.ux.x * f.halfW * sw + f.uz.x * f.halfD * sd,
      z: f.center.z + f.ux.z * f.halfW * sw + f.uz.z * f.halfD * sd,
    });
  }
  return out;
}

/** Half-extent of a footprint projected onto a unit axis. */
export function extentAlong(f: Footprint, axis: Vec2Mm): number {
  return f.halfW * Math.abs(dot(f.ux, axis)) + f.halfD * Math.abs(dot(f.uz, axis));
}

/** Oriented-rectangle overlap (separating-axis test). Touching within
 *  `eps` is NOT an overlap. */
export function footprints2dOverlap(a: Footprint, b: Footprint, eps = 1): boolean {
  const d = { x: b.center.x - a.center.x, z: b.center.z - a.center.z };
  for (const axis of [a.ux, a.uz, b.ux, b.uz]) {
    const dist = Math.abs(dot(d, axis));
    if (dist >= extentAlong(a, axis) + extentAlong(b, axis) - eps) return false;
  }
  return true;
}

export function verticalOverlap(a: Footprint, b: Footprint, eps = 1): boolean {
  return a.yMin < b.yMax - eps && b.yMin < a.yMax - eps;
}

export function footprintsCollide(a: Footprint, b: Footprint, eps = 1): boolean {
  return verticalOverlap(a, b, eps) && footprints2dOverlap(a, b, eps);
}

export function inflateFootprint(f: Footprint, mm: number): Footprint {
  return { ...f, halfW: Math.max(0, f.halfW + mm), halfD: Math.max(0, f.halfD + mm) };
}

/** True when every corner of the footprint (shrunk by `eps`) lies inside
 *  the floor polygon. Wall crossings at reflex corners are caught
 *  separately by the wall-solid test. */
export function footprintInsidePolygon(f: Footprint, polygon: FloorPolygon, eps = 1): boolean {
  const shrunk = inflateFootprint(f, -eps);
  return footprintCorners(shrunk).every((c) => pointInPolygon(c, polygon));
}

/** The wall's solid body. The design line is the INTERIOR face and the
 *  wall extends OUTWARD (wall-local Z ∈ [-thickness, 0]) — see
 *  wall-render-transform.ts. */
export function wallSolidFootprint(wall: WallDefinition): Footprint {
  const length = getWallFrame(wall).lengthMm;
  return footprintFromWallLocal(wall, {
    x0: 0,
    x1: length,
    z0: -Math.max(wall.thicknessMm, 1),
    z1: 0,
    y0: 0,
    y1: wall.heightMm,
  });
}

/** Front direction of a scene asset with Y rotation `deg`. Matches the
 *  wall-attachment resolver: an asset's front is its local -Z, so a
 *  rotation of 180° faces world +Z. */
export function assetFacing(rotationYDeg: number): Vec2Mm {
  const t = rotationYDeg * DEG;
  return { x: -Math.sin(t), z: -Math.cos(t) };
}

/** Y rotation (degrees, normalized to (-180, 180]) that makes a scene
 *  asset face `direction`. Inverse of `assetFacing`. */
export function rotationYDegFacing(direction: Vec2Mm): number {
  const d = normalize(direction);
  return normalizeDeg(Math.atan2(-d.x, -d.z) / DEG);
}

export function normalizeDeg(deg: number): number {
  let d = deg % 360;
  if (d <= -180) d += 360;
  if (d > 180) d -= 360;
  // Avoid "-0" leaking into persisted rows.
  return Object.is(d, -0) ? 0 : Math.round(d * 1e6) / 1e6;
}

/** Area-weighted centroid. Falls back to the vertex average for
 *  degenerate polygons. */
export function polygonCentroid(points: readonly Vec2Mm[]): Vec2Mm {
  let a2 = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const q = points[(i + 1) % points.length]!;
    const cross = p.x * q.z - q.x * p.z;
    a2 += cross;
    cx += (p.x + q.x) * cross;
    cz += (p.z + q.z) * cross;
  }
  if (Math.abs(a2) < 1e-6) {
    const n = Math.max(points.length, 1);
    return {
      x: points.reduce((s, p) => s + p.x, 0) / n,
      z: points.reduce((s, p) => s + p.z, 0) / n,
    };
  }
  return { x: cx / (3 * a2), z: cz / (3 * a2) };
}

export function polygonArea(points: readonly Vec2Mm[]): number {
  let a2 = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const q = points[(i + 1) % points.length]!;
    a2 += p.x * q.z - q.x * p.z;
  }
  return Math.abs(a2) / 2;
}

/** Distance from `origin` along unit `dir` to the nearest polygon edge,
 *  or Infinity when the ray never hits an edge. */
export function rayToPolygonEdge(origin: Vec2Mm, dir: Vec2Mm, points: readonly Vec2Mm[]): number {
  let best = Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const q = points[(i + 1) % points.length]!;
    const e = { x: q.x - p.x, z: q.z - p.z };
    const denom = dir.x * e.z - dir.z * e.x;
    if (Math.abs(denom) < 1e-9) continue;
    const w = { x: p.x - origin.x, z: p.z - origin.z };
    const t = (w.x * e.z - w.z * e.x) / denom;
    const u = (w.x * dir.z - w.z * dir.x) / denom;
    if (t > 1e-6 && u >= -1e-9 && u <= 1 + 1e-9 && t < best) best = t;
  }
  return best;
}

/** Compact serializable outline for previews (rounded mm). */
export function footprintOutline(f: Footprint): Vec2Mm[] {
  return footprintCorners(f).map((c) => ({ x: Math.round(c.x), z: Math.round(c.z) }));
}
