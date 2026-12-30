import {
  DEFAULT_WEIGHTS,
  type Category,
  type DesignLayout,
  type DesignScenario,
  type EvaluationMode,
  type PlacedCabinet,
} from "./types.js";

// Deterministic design evaluator. Every rule is versioned and carries its
// provenance. These are SCENARIO HEURISTICS for benchmarking layouts — not
// building codes, ADA rules or manufacturer specifications.

export const RULES = {
  containment: { id: "GEO-CONTAIN", version: 1, provenance: "Geometric fact: footprints must lie inside the room polygon (10 mm tolerance)." },
  collision: { id: "GEO-COLLIDE", version: 1, provenance: "Geometric fact: boxes sharing a height band may not overlap (>1 mm²)." },
  doorClearance: {
    id: "FN-DOOR-CLEAR",
    version: 1,
    provenance: "Benchmark heuristic (not a code requirement): keep a zone the door's width × 760 mm deep clear in front of each door.",
    depthMm: 760,
  },
  windowConflict: {
    id: "FN-WINDOW",
    version: 1,
    provenance: "Benchmark heuristic: wall/tall cabinets should not cover a window's vertical span on that wall.",
  },
  wallAlignment: {
    id: "FN-WALL-ALIGN",
    version: 1,
    provenance: "Benchmark heuristic: non-island cabinets should have their back within 50 mm of a wall.",
    toleranceMm: 50,
  },
} as const;

export interface Violation {
  rule: string;
  severity: "hard" | "soft";
  message: string;
}

export interface CategoryResult {
  score: number | null; // null = not evaluated (never silently counted)
  notes: string[];
}

export interface ScenarioResult {
  scenarioId: string;
  scenarioVersion: number;
  mode: EvaluationMode;
  status: "pass" | "fail" | "not_run";
  hardFailure: boolean;
  score: number; // 0–100, 0 when a hard failure occurred
  coverage: number; // fraction of weight that was actually evaluated
  categories: Record<Category, CategoryResult>;
  violations: Violation[];
}

// ─── Geometry helpers ───────────────────────────────────────────────────

type Pt = [number, number];
interface Rect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function footprint(c: { x: number; z: number; width: number; depth: number; rotationDeg: number }): Rect {
  const swap = c.rotationDeg === 90 || c.rotationDeg === 270;
  const w = swap ? c.depth : c.width;
  const d = swap ? c.width : c.depth;
  return { minX: c.x - w / 2, maxX: c.x + w / 2, minZ: c.z - d / 2, maxZ: c.z + d / 2 };
}

function corners(r: Rect): Pt[] {
  return [
    [r.minX, r.minZ],
    [r.maxX, r.minZ],
    [r.maxX, r.maxZ],
    [r.minX, r.maxZ],
  ];
}

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const d = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
  return w > 0 && d > 0 ? w * d : 0;
}

function distToSegment(p: Pt, a: Pt, b: Pt): number {
  const [px, pz] = p;
  const [ax, az] = a;
  const [bx, bz] = b;
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function pointInPolygon(p: Pt, poly: Pt[], tol: number): boolean {
  for (let i = 0; i < poly.length; i++) {
    if (distToSegment(p, poly[i]!, poly[(i + 1) % poly.length]!) <= tol) return true; // on the boundary
  }
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!;
    const [xj, zj] = poly[j]!;
    if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function verticalBand(c: PlacedCabinet): [number, number] {
  return [c.elevation, c.elevation + c.height];
}

function bandsOverlap(a: [number, number], b: [number, number]): boolean {
  return Math.min(a[1], b[1]) - Math.max(a[0], b[0]) > 1;
}

/** Inward-facing zone in front of an opening on wall `i`. */
function openingZone(poly: Pt[], wall: number, offset: number, width: number, depth: number): Pt[] | null {
  const a = poly[wall];
  const b = poly[(wall + 1) % poly.length];
  if (!a || !b) return null;
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const ux = (b[0] - a[0]) / len;
  const uz = (b[1] - a[1]) / len;
  // Inward normal: pick the side whose probe point is inside the room.
  let nx = -uz;
  let nz = ux;
  const mid: Pt = [a[0] + ux * (offset + width / 2), a[1] + uz * (offset + width / 2)];
  if (!pointInPolygon([mid[0] + nx * 50, mid[1] + nz * 50], poly, 0)) {
    nx = -nx;
    nz = -nz;
  }
  const s: Pt = [a[0] + ux * offset, a[1] + uz * offset];
  const e: Pt = [a[0] + ux * (offset + width), a[1] + uz * (offset + width)];
  return [s, e, [e[0] + nx * depth, e[1] + nz * depth], [s[0] + nx * depth, s[1] + nz * depth]];
}

function rectOfPoly(p: Pt[]): Rect {
  const xs = p.map((q) => q[0]);
  const zs = p.map((q) => q[1]);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
}

function nearestWall(poly: Pt[], r: Rect): { wall: number; distance: number } {
  let best = { wall: -1, distance: Infinity };
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const d = Math.min(...corners(r).map((c) => distToSegment(c, a, b)));
    if (d < best.distance) best = { wall: i, distance: d };
  }
  return best;
}

// ─── Evaluation ─────────────────────────────────────────────────────────

export function evaluateLayout(
  scenario: DesignScenario,
  layout: DesignLayout | null,
  mode: EvaluationMode,
  weights: Record<Category, number> = { ...DEFAULT_WEIGHTS },
): ScenarioResult {
  const empty = (notes: string[]): CategoryResult => ({ score: null, notes });
  const categories: Record<Category, CategoryResult> = {
    geometry: empty([]),
    instruction: empty([]),
    functional: empty([]),
    completeness: empty([]),
    visual: empty(["Not evaluated: requires rendered views + visual review (deterministic checks cannot judge aesthetics)."]),
    persistence: empty(["Not evaluated in this mode: requires saving through the product API and reloading."]),
  };
  const base = { scenarioId: scenario.id, scenarioVersion: scenario.version, mode };

  if (!layout) {
    return { ...base, status: "not_run", hardFailure: false, score: 0, coverage: 0, categories, violations: [] };
  }

  const violations: Violation[] = [];
  const poly = scenario.room.polygon as Pt[];

  // Refusal / clarification scenarios.
  if (scenario.expectedOutcome !== "designed" || layout.outcome !== "designed") {
    const correct = layout.outcome === scenario.expectedOutcome;
    if (!correct) {
      violations.push({
        rule: "BEHAVIOUR",
        severity: "hard",
        message: `Expected outcome "${scenario.expectedOutcome}", got "${layout.outcome}"`,
      });
    }
    const placedSomething = layout.cabinets.length + layout.assets.length > 0;
    if (scenario.expectedOutcome !== "designed" && placedSomething) {
      violations.push({ rule: "BEHAVIOUR", severity: "hard", message: "Placed objects for a request that should be refused or clarified" });
    }
    const hard = violations.some((v) => v.severity === "hard");
    categories.instruction = { score: hard ? 0 : 1, notes: [correct ? "Correct refusal/clarification behaviour" : "Wrong behaviour"] };
    return { ...base, status: hard ? "fail" : "pass", hardFailure: hard, score: hard ? 0 : 100, coverage: weights.instruction, categories, violations };
  }

  const all = [...scenario.existing, ...layout.cabinets];

  // Geometry: containment + collisions.
  let geoProblems = 0;
  for (const c of all) {
    const fp = footprint(c);
    if (!corners(fp).every((p) => pointInPolygon(p, poly, 10))) {
      violations.push({ rule: RULES.containment.id, severity: "hard", message: `${c.id} extends outside the room` });
      geoProblems++;
    }
    if (c.elevation + c.height > scenario.room.ceiling + 1) {
      violations.push({ rule: RULES.containment.id, severity: "hard", message: `${c.id} is taller than the ceiling` });
      geoProblems++;
    }
  }
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i]!;
      const b = all[j]!;
      if (bandsOverlap(verticalBand(a), verticalBand(b)) && overlapArea(footprint(a), footprint(b)) > 1) {
        violations.push({ rule: RULES.collision.id, severity: "hard", message: `${a.id} overlaps ${b.id}` });
        geoProblems++;
      }
    }
  }
  for (const asset of layout.assets) {
    if (!corners(footprint(asset)).every((p) => pointInPolygon(p, poly, 10))) {
      violations.push({ rule: RULES.containment.id, severity: "hard", message: `asset ${asset.id} extends outside the room` });
      geoProblems++;
    }
    for (const c of all) {
      if (asset.height > 0 && c.elevation < asset.height && overlapArea(footprint(asset), footprint(c)) > 1) {
        violations.push({ rule: RULES.collision.id, severity: "hard", message: `asset ${asset.id} overlaps ${c.id}` });
        geoProblems++;
      }
    }
  }
  const objects = Math.max(1, all.length + layout.assets.length);
  categories.geometry = { score: Math.max(0, 1 - geoProblems / objects), notes: [`${geoProblems} geometric problem(s) across ${objects} objects`] };

  // Catalog validity (hard: invented ids / types).
  for (const c of layout.cabinets) {
    if (!scenario.cabinetCatalog.includes(c.type)) {
      violations.push({ rule: "CATALOG", severity: "hard", message: `${c.id} uses cabinet type "${c.type}" not in the catalog` });
    }
  }
  for (const a of layout.assets) {
    if (!scenario.assetCatalog.includes(a.assetId)) {
      violations.push({ rule: "CATALOG", severity: "hard", message: `asset ${a.id} references unknown asset "${a.assetId}"` });
    }
  }

  // Functional: openings + wall alignment.
  let fnChecks = 0;
  let fnFails = 0;
  for (const o of scenario.room.openings) {
    if (o.kind === "door" || o.kind === "opening") {
      const zone = openingZone(poly, o.wall, o.offset, o.width, RULES.doorClearance.depthMm);
      if (!zone) continue;
      const zr = rectOfPoly(zone);
      for (const c of all) {
        fnChecks++;
        if (c.elevation < 2_000 && overlapArea(footprint(c), zr) > 1) {
          fnFails++;
          violations.push({ rule: RULES.doorClearance.id, severity: "hard", message: `${c.id} blocks the door on wall ${o.wall}` });
        }
      }
    } else {
      const zone = openingZone(poly, o.wall, o.offset, o.width, 400);
      if (!zone) continue;
      const zr = rectOfPoly(zone);
      for (const c of all.filter((x) => x.type === "wall" || x.type === "tall")) {
        fnChecks++;
        if (bandsOverlap(verticalBand(c), [o.sill, o.sill + o.height]) && overlapArea(footprint(c), zr) > 1) {
          fnFails++;
          violations.push({ rule: RULES.windowConflict.id, severity: "soft", message: `${c.id} covers the window on wall ${o.wall}` });
        }
      }
    }
  }
  for (const c of layout.cabinets.filter((x) => x.type !== "island")) {
    fnChecks++;
    const { distance } = nearestWall(poly, footprint(c));
    if (distance > RULES.wallAlignment.toleranceMm) {
      fnFails++;
      violations.push({ rule: RULES.wallAlignment.id, severity: "soft", message: `${c.id} is ${Math.round(distance)} mm from the nearest wall` });
    }
  }
  categories.functional = { score: fnChecks === 0 ? 1 : 1 - fnFails / fnChecks, notes: [`${fnFails}/${fnChecks} functional checks failed`] };

  // Instruction adherence.
  let reqPass = 0;
  for (const r of scenario.requirements) {
    let ok = true;
    switch (r.kind) {
      case "include_type":
        ok = layout.cabinets.filter((c) => c.type === r.type).length >= r.min;
        break;
      case "include_asset":
        ok = layout.assets.filter((a) => a.assetId === r.assetId).length >= r.min;
        break;
      case "max_cabinets":
        ok = layout.cabinets.length <= r.max;
        break;
      case "use_walls": {
        const used = new Set(layout.cabinets.filter((c) => c.type !== "island").map((c) => nearestWall(poly, footprint(c)).wall));
        ok = r.walls.every((w) => used.has(w));
        break;
      }
      case "avoid_wall":
        ok = !layout.cabinets.some((c) => c.type !== "island" && nearestWall(poly, footprint(c)).wall === r.wall);
        break;
      case "preserve_existing":
        ok = r.ids.every((id) => !layout.cabinets.some((c) => c.id === id)); // existing must not be re-placed/duplicated
        break;
    }
    if (ok) reqPass++;
    else violations.push({ rule: `REQ-${r.kind}`, severity: "soft", message: `Requirement not met: ${JSON.stringify(r)}` });
  }
  categories.instruction = {
    score: scenario.requirements.length === 0 ? 1 : reqPass / scenario.requirements.length,
    notes: [`${reqPass}/${scenario.requirements.length} requirements met`],
  };

  // Completeness.
  const n = layout.cabinets.length;
  categories.completeness = {
    score: scenario.minCabinets === 0 ? (n > 0 ? 1 : 0) : Math.min(1, n / scenario.minCabinets),
    notes: [`${n} cabinets placed (scenario minimum ${scenario.minCabinets})`],
  };

  // Aggregate over evaluated categories only; hard failures override.
  let weighted = 0;
  let coverage = 0;
  for (const [cat, w] of Object.entries(weights) as [Category, number][]) {
    const s = categories[cat].score;
    if (s === null) continue;
    weighted += s * w;
    coverage += w;
  }
  const hardFailure = violations.some((v) => v.severity === "hard");
  const score = hardFailure || coverage === 0 ? 0 : Math.round((weighted / coverage) * 100);
  return { ...base, status: hardFailure || score < 70 ? "fail" : "pass", hardFailure, score, coverage: Math.round(coverage * 100) / 100, categories, violations };
}
