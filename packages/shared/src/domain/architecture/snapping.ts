import type { Vec2Mm } from "./types";

// Plan-editing snapping — pure, unit-agnostic (mm in, mm out).
//
// Priority (first match wins):
//   1. free          — no snapping at all (UI: hold Alt)
//   2. endpoint      — within `endpointRadiusMm` of a target point
//   3. angle step    — when `angleStepDeg` is set (UI: hold Shift): the
//                      segment from anchors[0] snaps to the nearest
//                      multiple of the step, length preserved
//   4. axis          — default magnetism: X and Z snap INDEPENDENTLY to
//                      any anchor within `axisSnapMm`, making the segment
//                      to that anchor exactly vertical / horizontal
//
// Callers pass screen-scaled radii (e.g. 8 px × mm-per-px) so snapping
// feels the same at any zoom.

export interface PlanSnapOptions {
  endpointRadiusMm: number;
  axisSnapMm: number;
  /** e.g. 15 / 30 / 45 / 90. null/undefined = no angle stepping. */
  angleStepDeg?: number | null;
  free?: boolean;
}

export type PlanSnapGuide =
  | { kind: "endpoint"; atMm: Vec2Mm }
  /** axis "x": the point shares the anchor's X (vertical guide line). */
  | { kind: "axis"; axis: "x" | "z"; throughMm: Vec2Mm }
  | { kind: "angle"; angleDeg: number; fromMm: Vec2Mm };

export interface PlanSnapResult {
  pointMm: Vec2Mm;
  guides: PlanSnapGuide[];
}

export function snapPlanPoint(
  rawMm: Vec2Mm,
  context: { anchors?: Vec2Mm[]; targets?: Vec2Mm[] },
  options: PlanSnapOptions,
): PlanSnapResult {
  const p = { x: rawMm.x, z: rawMm.z };
  if (options.free) return { pointMm: p, guides: [] };

  // 2. Endpoint
  let best: Vec2Mm | null = null;
  let bestD = Infinity;
  for (const t of context.targets ?? []) {
    const d = Math.hypot(t.x - p.x, t.z - p.z);
    if (d <= options.endpointRadiusMm && d < bestD) {
      best = t;
      bestD = d;
    }
  }
  if (best) return { pointMm: { x: best.x, z: best.z }, guides: [{ kind: "endpoint", atMm: { ...best } }] };

  const anchors = context.anchors ?? [];

  // 3. Angle step
  const step = options.angleStepDeg;
  if (step && step > 0 && anchors[0]) {
    const a = anchors[0];
    const dx = p.x - a.x;
    const dz = p.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len > 0) {
      const deg = (Math.atan2(dz, dx) * 180) / Math.PI;
      const snapped = Math.round(deg / step) * step;
      const rad = (snapped * Math.PI) / 180;
      const out = { x: a.x + Math.cos(rad) * len, z: a.z + Math.sin(rad) * len };
      return {
        pointMm: cleanAxis(out, a),
        guides: [{ kind: "angle", angleDeg: ((snapped % 360) + 360) % 360, fromMm: { ...a } }],
      };
    }
  }

  // 4. Axis (independent X / Z)
  const guides: PlanSnapGuide[] = [];
  let bestX: Vec2Mm | null = null;
  let bestZ: Vec2Mm | null = null;
  for (const a of anchors) {
    const dx = Math.abs(p.x - a.x);
    const dz = Math.abs(p.z - a.z);
    if (dx <= options.axisSnapMm && (!bestX || dx < Math.abs(p.x - bestX.x))) bestX = a;
    if (dz <= options.axisSnapMm && (!bestZ || dz < Math.abs(p.z - bestZ.z))) bestZ = a;
  }
  if (bestX) {
    p.x = bestX.x;
    guides.push({ kind: "axis", axis: "x", throughMm: { ...bestX } });
  }
  if (bestZ) {
    p.z = bestZ.z;
    guides.push({ kind: "axis", axis: "z", throughMm: { ...bestZ } });
  }
  return { pointMm: p, guides };
}

/** Removes float noise on exact horizontal / vertical results. */
function cleanAxis(p: Vec2Mm, a: Vec2Mm): Vec2Mm {
  const x = Math.abs(p.x - a.x) < 1e-6 ? a.x : p.x;
  const z = Math.abs(p.z - a.z) < 1e-6 ? a.z : p.z;
  return { x: Math.round(x * 1e6) / 1e6, z: Math.round(z * 1e6) / 1e6 };
}
