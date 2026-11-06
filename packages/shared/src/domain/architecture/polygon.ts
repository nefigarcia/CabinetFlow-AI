import type { RoomArchitecture, Vec2Mm, WallDefinition } from "./types";

// Floor-plan polygon math for the Room Architecture Engine.
//
// The "floor polygon" is the closed 2D contour formed by walking the walls
// in order and taking their start points. For legacy rectangular rooms
// (LEGACY_WALL_IDS south → east → north → west) the polygon is a well-
// defined 4-point rectangle. For custom-drawn architectures the polygon
// tracks whatever the user has authored — see `polygonWinding` and
// `polygonSelfIntersects` for topology sanity checks.
//
// Coordinates are millimeters, matching the rest of the architecture
// domain. Y is dropped (top-down view).

export interface FloorPolygon {
  /** Ordered polygon vertices. First vertex is not repeated at the end. */
  pointsMm: Vec2Mm[];
}

const EPS_MM = 1e-3;

/** Ordered polygon from wall start points. Returns null when there are
 *  fewer than 3 walls (no valid closed shape). */
export function extractFloorPolygon(architecture: RoomArchitecture): FloorPolygon | null {
  if (architecture.walls.length < 3) return null;
  return { pointsMm: architecture.walls.map((w) => ({ ...w.startMm })) };
}

/** True if `p` lies strictly inside the polygon (or on the boundary — we
 *  use the standard ray-cast which counts boundary points as inside for
 *  half of the tie edges; that's acceptable for our warning-only use). */
export function pointInPolygon(p: Vec2Mm, polygon: FloorPolygon): boolean {
  const pts = polygon.pointsMm;
  if (pts.length < 3) return false;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const pi = pts[i]!;
    const pj = pts[j]!;
    const intersects =
      pi.z > p.z !== pj.z > p.z &&
      p.x < ((pj.x - pi.x) * (p.z - pi.z)) / (pj.z - pi.z + Number.EPSILON) + pi.x;
    if (intersects) inside = !inside;
  }
  return inside;
}

/** Signed 2× polygon area in the XZ plane. Positive → CCW winding (right-
 *  hand normals point INTO the polygon in our coordinate convention).
 *  Negative → CW. The magnitude is 2× the polygon area (unsigned). */
export function polygonSignedArea2(polygon: FloorPolygon): number {
  const pts = polygon.pointsMm;
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    s += a.x * b.z - b.x * a.z;
  }
  return s;
}

export type PolygonWinding = "ccw" | "cw" | "degenerate";

export function polygonWinding(polygon: FloorPolygon): PolygonWinding {
  const s = polygonSignedArea2(polygon);
  if (Math.abs(s) < EPS_MM) return "degenerate";
  return s > 0 ? "ccw" : "cw";
}

/** True if two closed segments (a1,a2) and (b1,b2) share a proper
 *  crossing (not just touching at a shared endpoint). Used by topology
 *  self-intersection detection — adjacent edges are excluded by callers. */
export function segmentsCrossProperly(
  a1: Vec2Mm,
  a2: Vec2Mm,
  b1: Vec2Mm,
  b2: Vec2Mm,
): boolean {
  const d1 = orient(b1, b2, a1);
  const d2 = orient(b1, b2, a2);
  const d3 = orient(a1, a2, b1);
  const d4 = orient(a1, a2, b2);
  if (
    ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
    ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
  ) {
    return true;
  }
  return false;
}

function orient(p: Vec2Mm, q: Vec2Mm, r: Vec2Mm): number {
  return (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
}

/** Returns any pair (i, j) of edge indices whose segments cross properly.
 *  Empty array when the polygon has no self-intersections. Adjacent edges
 *  (sharing an endpoint) are excluded. */
export function polygonSelfIntersections(polygon: FloorPolygon): Array<[number, number]> {
  const pts = polygon.pointsMm;
  const n = pts.length;
  const out: Array<[number, number]> = [];
  if (n < 4) return out;
  for (let i = 0; i < n; i++) {
    const a1 = pts[i]!;
    const a2 = pts[(i + 1) % n]!;
    for (let j = i + 2; j < n; j++) {
      // Skip the wrap-around edge that neighbors edge i.
      if (i === 0 && j === n - 1) continue;
      const b1 = pts[j]!;
      const b2 = pts[(j + 1) % n]!;
      if (segmentsCrossProperly(a1, a2, b1, b2)) out.push([i, j]);
    }
  }
  return out;
}

/** Fan triangulation from the first vertex. Correct ONLY for convex
 *  polygons — kept for backward compatibility. Use `triangulatePolygon`
 *  (ear clipping) for room floors/ceilings, which may be concave. */
export function triangulatePolygonFan(polygon: FloorPolygon): Array<[Vec2Mm, Vec2Mm, Vec2Mm]> {
  const pts = polygon.pointsMm;
  if (pts.length < 3) return [];
  const anchor = pts[0]!;
  const out: Array<[Vec2Mm, Vec2Mm, Vec2Mm]> = [];
  for (let i = 1; i < pts.length - 1; i++) {
    out.push([anchor, pts[i]!, pts[i + 1]!]);
  }
  return out;
}

export type Triangle2 = [Vec2Mm, Vec2Mm, Vec2Mm];

/** Area (unsigned, mm²) of a list of triangles. Test / sanity helper. */
export function trianglesArea(tris: Triangle2[]): number {
  let s = 0;
  for (const [a, b, c] of tris) s += Math.abs(orient(a, b, c)) / 2;
  return s;
}

/**
 * Deterministic ear-clipping triangulation for SIMPLE polygons — convex
 * or concave (L / U / arbitrary). Either winding is accepted; output
 * triangles are counter-clockwise (positive orient). Collinear and
 * duplicate vertices are dropped without emitting slivers.
 *
 * Self-intersecting polygons have no valid triangulation: when no ear can
 * be found the function returns `[]` (callers fall back / warn — topology
 * validation already reports ROOM_WALLS_SELF_INTERSECT). O(n³) worst case,
 * which is irrelevant at room-polygon sizes.
 */
export function triangulatePolygon(polygon: FloorPolygon): Triangle2[] {
  const src = polygon.pointsMm;
  if (src.length < 3) return [];
  if (polygonSelfIntersections(polygon).length > 0) return [];
  const signed2 = polygonSignedArea2(polygon);
  const ccw = signed2 >= 0;
  // Work on a CCW index ring.
  const ring: number[] = src.map((_, i) => i);
  if (!ccw) ring.reverse();

  const out: Triangle2[] = [];
  const EPS = 1e-9;
  let guard = 0;
  while (ring.length > 3 && guard++ < 10_000) {
    let clipped = false;
    for (let k = 0; k < ring.length; k++) {
      const ia = ring[(k + ring.length - 1) % ring.length]!;
      const ib = ring[k]!;
      const ic = ring[(k + 1) % ring.length]!;
      const a = src[ia]!;
      const b = src[ib]!;
      const c = src[ic]!;
      const cross = orient(a, b, c);
      if (Math.abs(cross) <= EPS * (1 + Math.abs(a.x) + Math.abs(a.z))) {
        // Collinear / duplicate vertex — drop it, no triangle.
        ring.splice(k, 1);
        clipped = true;
        break;
      }
      if (cross < 0) continue; // reflex vertex
      let containsOther = false;
      for (const ip of ring) {
        if (ip === ia || ip === ib || ip === ic) continue;
        const p = src[ip]!;
        // Vertices coincident with the ear's corners don't block it.
        if ((p.x === a.x && p.z === a.z) || (p.x === b.x && p.z === b.z) || (p.x === c.x && p.z === c.z)) continue;
        if (pointInTriangleInclusive(p, a, b, c)) {
          containsOther = true;
          break;
        }
      }
      if (containsOther) continue;
      out.push([a, b, c]);
      ring.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) return []; // no ear → not a simple polygon
  }
  if (ring.length === 3) {
    const a = src[ring[0]!]!;
    const b = src[ring[1]!]!;
    const c = src[ring[2]!]!;
    if (orient(a, b, c) > 0) out.push([a, b, c]);
  }
  // Self-consistency: a simple polygon's triangles tile it exactly. Any
  // mismatch (touching / degenerate input) → no triangulation.
  const expected = Math.abs(signed2) / 2;
  if (Math.abs(trianglesArea(out) - expected) > 1e-6 * Math.max(1, expected)) return [];
  return out;
}

function pointInTriangleInclusive(p: Vec2Mm, a: Vec2Mm, b: Vec2Mm, c: Vec2Mm): boolean {
  return orient(a, b, p) >= 0 && orient(b, c, p) >= 0 && orient(c, a, p) >= 0;
}

/** AABB of the polygon vertices (millimeters). */
export function polygonAabb(polygon: FloorPolygon): {
  min: Vec2Mm;
  max: Vec2Mm;
} | null {
  const pts = polygon.pointsMm;
  if (pts.length === 0) return null;
  let minX = pts[0]!.x;
  let maxX = pts[0]!.x;
  let minZ = pts[0]!.z;
  let maxZ = pts[0]!.z;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  return { min: { x: minX, z: minZ }, max: { x: maxX, z: maxZ } };
}

/** Endpoint continuity gap between consecutive walls. Returns the distance
 *  from wall[i].end to wall[i+1].start (wraps at end). Zero when perfectly
 *  contiguous. */
export function endpointGaps(walls: WallDefinition[]): number[] {
  const n = walls.length;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = walls[i]!.endMm;
    const b = walls[(i + 1) % n]!.startMm;
    out.push(Math.hypot(b.x - a.x, b.z - a.z));
  }
  return out;
}
