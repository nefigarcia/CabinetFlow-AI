import type { CabinetType } from "../../types/cabinet";
import type { Vec2Mm, WallDefinition } from "../architecture/types";
import { getWallFrame, wallLocalToWorld, worldToWallLocal } from "../architecture/wall-math";
import { resolveWithWall } from "../architecture/wall-attachment-resolver";
import {
  computeCabinetWorldPosition,
  defaultBaseElevationMm,
  isFloorMountedCabinetType,
  withCabinetWallPlacement,
} from "../cabinets/wall-placement";
import type { SceneAssetInstanceCreateInput } from "../sceneAssets/scene-asset-instance";
import { resolvePlanningClearances, type PlanningClearances } from "./config";
import type { RoomPlanningContext } from "./context";
import type { PlanningAssetEntry } from "./asset-catalog";
import {
  add,
  extentAlong,
  footprintCorners,
  footprintFromTransform,
  footprintFromWallLocal,
  footprintInsidePolygon,
  footprintOutline,
  footprintsCollide,
  inflateFootprint,
  normalizeDeg,
  rayToPolygonEdge,
  rotationYDegFacing,
  wallSolidFootprint,
  type Footprint,
} from "./geometry";
import { plannerError, plannerWarning, type PlannerIssue, type PlannerIssueCode } from "./issues";
import type {
  PlacementRelationship,
  PlannedCabinet,
  PlannedSceneAsset,
  RoomDesignPlan,
  UnavailableAsset,
} from "./schema";
import {
  candidateOffsets,
  openingBlockedIntervals,
  openingVerticalExtent,
  bandsOverlap,
  subtractIntervals,
  type Interval,
} from "./wall-intervals";

// Deterministic Space Planner.
//
// The model proposes intent; this module decides geometry. One pass, no
// randomness, no model retries:
//
//   1. referential checks (wall ids, asset ids, relationship targets)
//   2. wall cabinets  — 1D interval search along each REAL wall
//   3. free cabinets  — bounded ring search (islands), walkway clearance
//   4. scene assets   — relationship → desired transform → bounded
//                       line + ring candidate search
//
// Every placed item becomes an obstacle for the next. Hard conflicts
// (outside room, through a wall, collision, door circulation) are never
// accepted; soft planning clearances are preferred and downgraded to a
// warning only when no clear candidate exists. An item that cannot be
// placed is reported as an ERROR — never silently forced.

export interface ResolvedCabinet {
  clientId: string;
  name: string;
  type: CabinetType;
  width: number;
  height: number;
  depth: number;
  posX: number;
  posY: number;
  posZ: number;
  /** Cabinet.parameters to persist — includes canonical `wallPlacement`
   *  for wall-attached cabinets. */
  parameters: Record<string, unknown>;
  placement: { kind: "wall"; wallId: string; offsetMm: number; elevationMm: number } | { kind: "free" };
  footprint: Footprint;
  outline: Vec2Mm[];
}

export interface ResolvedSceneAsset {
  clientId: string;
  assetDefinitionId: string;
  name: string;
  category: PlanningAssetEntry["category"];
  kind: string;
  flat: boolean;
  wallId?: string;
  create: SceneAssetInstanceCreateInput;
  footprint: Footprint;
  outline: Vec2Mm[];
}

export interface UnresolvedPlanItem {
  clientId: string;
  itemType: "cabinet" | "sceneAsset";
  name: string;
  code: PlannerIssueCode;
}

export interface RoomDesignValidationSummary {
  cabinetCount: number;
  sceneAssetCount: number;
  wallsUsed: string[];
  unavailableAssets: UnavailableAsset[];
  errorCount: number;
  warningCount: number;
  /** Errors block Apply; warnings do not. */
  canApply: boolean;
}

export interface RoomDesignResolution {
  plan: RoomDesignPlan;
  cabinets: ResolvedCabinet[];
  sceneAssets: ResolvedSceneAsset[];
  unresolved: UnresolvedPlanItem[];
  issues: PlannerIssue[];
  summary: RoomDesignValidationSummary;
}

export interface ResolveRoomDesignInput {
  plan: RoomDesignPlan;
  context: RoomPlanningContext;
  catalog: readonly PlanningAssetEntry[];
  clearances?: Partial<PlanningClearances>;
}

// ─── Internal state ────────────────────────────────────────────────────

type ObstacleKind = "cabinet" | "asset" | "door_zone" | "wall";

interface Obstacle {
  id: string;
  kind: ObstacleKind;
  label: string;
  footprint: Footprint;
  flat: boolean;
  floorStanding: boolean;
  /** Soft planning clearance kept clear in front of floor cabinets. */
  frontZone?: Footprint;
}

interface PlacedTarget {
  id: string;
  kind: "cabinet" | "asset";
  footprint: Footprint;
  facing: Vec2Mm;
  rotationYDeg: number;
  /** Wall-local span for wall-attached items (cabinets + wall assets). */
  wallSpan?: { wallId: string; x0: number; x1: number; yMin: number; yMax: number };
}

interface Subject {
  isCabinet: boolean;
  flat: boolean;
  /** Free-standing cabinet (island): walkway clearance applies. */
  freeCabinet?: boolean;
  /** Wall-attached item: skip front-clearance soft checks. */
  wallAttached?: boolean;
}

interface CheckResult {
  hard: { code: PlannerIssueCode; detail: string } | null;
  soft: string | null;
}

interface Candidate {
  center: Vec2Mm;
  rotationYDeg: number;
}

class PlannerState {
  readonly cfg: PlanningClearances;
  readonly ctx: RoomPlanningContext;
  readonly walls = new Map<string, WallDefinition>();
  readonly wallLabels = new Map<string, string>();
  readonly polygon: { pointsMm: Vec2Mm[] };
  readonly obstacles: Obstacle[] = [];
  readonly targets = new Map<string, PlacedTarget>();
  readonly issues: PlannerIssue[] = [];

  constructor(ctx: RoomPlanningContext, cfg: PlanningClearances) {
    this.ctx = ctx;
    this.cfg = cfg;
    this.polygon = { pointsMm: ctx.room.floorPolygonMm };
    for (const w of ctx.architecture.walls) this.walls.set(w.id, w);
    for (const w of ctx.walls) this.wallLabels.set(w.id, `${w.label} (${w.side})`);

    for (const wall of ctx.architecture.walls) {
      this.obstacles.push({
        id: `wall:${wall.id}`,
        kind: "wall",
        label: this.wallLabel(wall.id),
        footprint: wallSolidFootprint(wall),
        flat: false,
        floorStanding: true,
      });
      for (const o of wall.openings) {
        if (o.type !== "door") continue;
        this.obstacles.push({
          id: `door:${o.id}`,
          kind: "door_zone",
          label: o.label ?? `door on ${this.wallLabel(wall.id)}`,
          footprint: footprintFromWallLocal(wall, {
            x0: o.offsetMm,
            x1: o.offsetMm + o.widthMm,
            z0: 0,
            z1: Math.max(o.widthMm, cfg.doorCirculationMm),
            y0: 0,
            y1: o.heightMm,
          }),
          flat: false,
          floorStanding: true,
        });
      }
    }

    for (const c of ctx.existing.cabinets) {
      this.addCabinetObstacle(c.id, c.name, c.footprint, c.wallId ? this.walls.get(c.wallId) : undefined, c.offsetMm);
      this.targets.set(c.id, {
        id: c.id,
        kind: "cabinet",
        footprint: c.footprint,
        facing: c.facing,
        rotationYDeg: rotationYDegFacing(c.facing),
        ...(c.wallId && c.offsetMm !== undefined
          ? {
              wallSpan: {
                wallId: c.wallId,
                x0: c.offsetMm,
                x1: c.offsetMm + c.widthMm,
                yMin: c.elevationMm,
                yMax: c.elevationMm + c.heightMm,
              },
            }
          : {}),
      });
    }
    for (const a of ctx.existing.sceneAssets) {
      this.obstacles.push({
        id: a.id,
        kind: "asset",
        label: a.name,
        footprint: a.footprint,
        flat: a.flat,
        floorStanding: a.footprint.yMin < 50,
      });
      const wall = a.wallId ? this.walls.get(a.wallId) : undefined;
      this.targets.set(a.id, {
        id: a.id,
        kind: "asset",
        footprint: a.footprint,
        facing: a.facing,
        rotationYDeg: a.rotationYDeg,
        ...(wall ? { wallSpan: wallSpanOfFootprint(wall, a.footprint) } : {}),
      });
    }
  }

  wallLabel(wallId: string): string {
    return this.wallLabels.get(wallId) ?? wallId;
  }

  addCabinetObstacle(
    id: string,
    label: string,
    footprint: Footprint,
    wall: WallDefinition | undefined,
    offsetMm: number | undefined,
  ): void {
    const floorStanding = footprint.yMin < 50;
    let frontZone: Footprint | undefined;
    if (floorStanding) {
      const depth = footprint.halfD * 2;
      const width = footprint.halfW * 2;
      frontZone =
        wall && offsetMm !== undefined
          ? footprintFromWallLocal(wall, {
              x0: offsetMm,
              x1: offsetMm + width,
              z0: depth,
              z1: depth + this.cfg.cabinetFrontClearanceMm,
              y0: 0,
              y1: 900,
            })
          : { ...inflateFootprint(footprint, this.cfg.walkwayMm), yMin: 0, yMax: 900 };
    }
    this.obstacles.push({
      id,
      kind: "cabinet",
      label,
      footprint,
      flat: false,
      floorStanding,
      ...(frontZone ? { frontZone } : {}),
    });
  }

  check(fp: Footprint, subject: Subject): CheckResult {
    const eps = this.cfg.epsilonMm;
    const thing = subject.isCabinet ? "Cabinet" : "Asset";
    if (this.polygon.pointsMm.length >= 3 && !footprintInsidePolygon(fp, this.polygon, eps)) {
      return {
        hard: { code: subject.isCabinet ? "CABINET_OUTSIDE_ROOM" : "ASSET_OUTSIDE_ROOM", detail: `${thing} extends outside the room footprint` },
        soft: null,
      };
    }
    for (const o of this.obstacles) {
      if (o.kind === "wall") {
        if (footprintsCollide(fp, o.footprint, eps)) {
          return {
            hard: {
              code: subject.isCabinet ? "CABINET_OUTSIDE_ROOM" : "ASSET_INTERSECTS_WALL",
              detail: `${thing} intersects ${o.label}`,
            },
            soft: null,
          };
        }
        continue;
      }
      if (o.kind === "door_zone") {
        if (!subject.flat && footprintsCollide(fp, o.footprint, eps)) {
          return { hard: { code: "DOOR_CLEARANCE_CONFLICT", detail: `${thing} blocks the circulation zone of ${o.label}` }, soft: null };
        }
        continue;
      }
      // Rugs only conflict with floor-standing cabinets and other rugs;
      // furniture may stand on a rug.
      if (subject.flat && !o.flat && !(o.kind === "cabinet" && o.floorStanding)) continue;
      if (!subject.flat && o.flat) continue;
      if (footprintsCollide(fp, o.footprint, eps)) {
        return {
          hard: {
            code: subject.isCabinet ? "CABINET_COLLISION" : "ASSET_COLLISION",
            detail: `${thing} collides with "${o.label}"`,
          },
          soft: null,
        };
      }
    }

    let soft: string | null = null;
    if (!subject.flat && !subject.wallAttached) {
      for (const o of this.obstacles) {
        if (o.frontZone && fp.yMin < 900 && footprintsCollide(fp, o.frontZone, eps)) {
          soft = `less than ${this.cfg.cabinetFrontClearanceMm} mm planning clearance in front of "${o.label}"`;
          break;
        }
      }
      if (!soft && subject.freeCabinet) {
        const zone = { ...inflateFootprint(fp, this.cfg.walkwayMm), yMin: 0, yMax: 900 };
        for (const o of this.obstacles) {
          if (o.kind === "cabinet" && o.floorStanding && footprintsCollide(zone, o.footprint, eps)) {
            soft = `less than ${this.cfg.walkwayMm} mm walkway to "${o.label}"`;
            break;
          }
        }
      }
    }
    return { hard: null, soft };
  }

  /** Two-pass search: first candidate meeting every planning clearance,
   *  else first candidate with no hard conflict (soft → warning). */
  search(
    candidates: readonly Candidate[],
    make: (c: Candidate) => Footprint,
    subject: Subject,
  ): { pick: Candidate; footprint: Footprint; soft: string | null } | { fail: CheckResult["hard"] } {
    const results: { c: Candidate; fp: Footprint; r: CheckResult }[] = [];
    for (const c of candidates) {
      const fp = make(c);
      const r = this.check(fp, subject);
      if (!r.hard && !r.soft) return { pick: c, footprint: fp, soft: null };
      results.push({ c, fp, r });
    }
    const fallback = results.find((x) => !x.r.hard);
    if (fallback) return { pick: fallback.c, footprint: fallback.fp, soft: fallback.r.soft };
    return { fail: results[0]?.r.hard ?? { code: "PLACEMENT_UNRESOLVED", detail: "no candidate position" } };
  }

  ringCandidates(center: Vec2Mm, rotationYDeg: number): Candidate[] {
    const out: Candidate[] = [{ center: roundPt(center), rotationYDeg }];
    const step = this.cfg.searchStepMm;
    for (let r = step; r <= this.cfg.searchRadiusMm + 1e-6; r += step) {
      const n = Math.min(32, Math.max(8, Math.round((2 * Math.PI * r) / (step * 2))));
      for (let k = 0; k < n; k++) {
        const a = (2 * Math.PI * k) / n;
        out.push({ center: roundPt({ x: center.x + r * Math.cos(a), z: center.z + r * Math.sin(a) }), rotationYDeg });
      }
    }
    return out;
  }
}

/** Start offsets for a span of `width` inside each free interval: the
 *  clamped desired offset first, then 50 mm steps, all intervals merged
 *  and ordered by distance from `desired` (ties → smaller offset). */
function spanCandidates(
  free: readonly Interval[],
  width: number,
  desired: number,
  snapEdges: readonly number[] = [],
): number[] {
  const out = new Set<number>(candidateOffsets(free, width, desired).map((o) => Math.round(o)));
  for (const [a, b] of free) {
    for (const o of alongWallOffsets(desired, a, b - width, 50)) out.add(Math.round(o));
  }
  // Hug neighbouring obstacles exactly (e.g. the perpendicular run in a
  // corner) instead of stopping on the 50 mm grid.
  for (const e of snapEdges) {
    out.add(Math.round(e));
    out.add(Math.round(e - width));
  }
  return [...out]
    .filter((o) => free.some(([a, b]) => o >= a - 0.5 && o + width <= b + 0.5))
    .sort((p, q) => Math.abs(p - desired) - Math.abs(q - desired) || p - q);
}

function roundPt(p: Vec2Mm): Vec2Mm {
  return { x: Math.round(p.x), z: Math.round(p.z) };
}

function wallSpanOfFootprint(wall: WallDefinition, fp: Footprint): PlacedTarget["wallSpan"] {
  const frame = getWallFrame(wall);
  const local = worldToWallLocal(frame, { x: fp.center.x, y: 0, z: fp.center.z });
  const half = extentAlong(fp, frame.tangent);
  return { wallId: wall.id, x0: local.xMm - half, x1: local.xMm + half, yMin: fp.yMin, yMax: fp.yMax };
}

/** Wall-local X of the near/far edges of every cabinet / asset obstacle
 *  that sits within `depthMm` of the wall face — snap targets. */
function obstacleEdgesAlongWall(state: PlannerState, wall: WallDefinition, depthMm: number): number[] {
  const frame = getWallFrame(wall);
  const out: number[] = [];
  for (const o of state.obstacles) {
    if (o.kind !== "cabinet" && o.kind !== "asset") continue;
    const local = footprintCorners(o.footprint).map((c) => worldToWallLocal(frame, { x: c.x, y: 0, z: c.z }));
    const zMin = Math.min(...local.map((l) => l.zMm));
    const zMax = Math.max(...local.map((l) => l.zMm));
    if (zMax <= 0 || zMin >= depthMm) continue;
    out.push(Math.min(...local.map((l) => l.xMm)), Math.max(...local.map((l) => l.xMm)));
  }
  return out;
}

/** Wall-local spans on `wallId` already occupied in a vertical band. */
function occupiedOnWall(state: PlannerState, wallId: string, band: { yMin: number; yMax: number }): Interval[] {
  const out: Interval[] = [];
  for (const t of state.targets.values()) {
    if (t.wallSpan && t.wallSpan.wallId === wallId && bandsOverlap(t.wallSpan, band)) {
      out.push([t.wallSpan.x0, t.wallSpan.x1]);
    }
  }
  return out;
}

// ─── Cabinets ──────────────────────────────────────────────────────────

function cabinetParameters(cab: PlannedCabinet, plan: RoomDesignPlan): Record<string, unknown> {
  const role = cab.parameters.role ?? "cabinet";
  const finish = cab.parameters.finishStyle === "glass" ? "glass" : plan.primaryFinish;
  return { ...cab.parameters, role, finishStyle: finish };
}

function resolveWallCabinet(
  state: PlannerState,
  cab: PlannedCabinet & { placement: { kind: "wall" } },
  plan: RoomDesignPlan,
  chainEnd: Map<string, number>,
): ResolvedCabinet | PlannerIssueCode {
  const p = cab.placement;
  const wall = state.walls.get(p.wallId);
  if (!wall) {
    state.issues.push(
      plannerError("WALL_NOT_FOUND", `"${cab.name}" references wall "${p.wallId}", which does not exist in this room.`, {
        clientId: cab.clientId,
        wallId: p.wallId,
      }),
    );
    return "WALL_NOT_FOUND";
  }
  const label = state.wallLabel(wall.id);
  const lengthMm = getWallFrame(wall).lengthMm;

  if (cab.type === "corner") {
    state.issues.push(
      plannerWarning(
        "CORNER_CABINET_UNVERIFIED",
        `"${cab.name}" is a corner cabinet; the planner checks it as a straight box and does not verify blind-corner geometry.`,
        { clientId: cab.clientId, wallId: wall.id },
      ),
    );
  }

  let elevation = p.elevationMm ?? defaultBaseElevationMm(cab.type);
  if (isFloorMountedCabinetType(cab.type) && elevation !== 0) {
    state.issues.push(
      plannerWarning("CABINET_ELEVATION_ADJUSTED", `"${cab.name}" is floor-mounted; elevation set to 0 mm.`, {
        clientId: cab.clientId,
      }),
    );
    elevation = 0;
  }
  if (elevation + cab.height > wall.heightMm + 1) {
    state.issues.push(
      plannerError(
        "CABINET_EXCEEDS_WALL_HEIGHT",
        `"${cab.name}" (${Math.round(elevation + cab.height)} mm top) is taller than ${label} (${Math.round(wall.heightMm)} mm).`,
        { clientId: cab.clientId, wallId: wall.id },
      ),
    );
    return "CABINET_EXCEEDS_WALL_HEIGHT";
  }
  if (cab.width > lengthMm + 1) {
    state.issues.push(
      plannerError("CABINET_DOES_NOT_FIT_WALL", `"${cab.name}" (${Math.round(cab.width)} mm) is wider than ${label} (${Math.round(lengthMm)} mm).`, {
        clientId: cab.clientId,
        wallId: wall.id,
      }),
    );
    return "CABINET_DOES_NOT_FIT_WALL";
  }

  const band = { yMin: elevation, yMax: elevation + cab.height };
  const chainKey = `${wall.id}|${elevation < 500 ? "low" : "high"}`;

  // Desired offset: explicit → anchor → chain after the previous planned
  // cabinet in the same band on this wall.
  let desired: number;
  let explicit = true;
  if (p.offsetMm !== undefined) desired = p.offsetMm;
  else if (p.anchor === "start") desired = 0;
  else if (p.anchor === "end") desired = lengthMm - cab.width;
  else if (p.anchor === "center") desired = (lengthMm - cab.width) / 2;
  else if (p.anchor === "under_window") {
    const windows = wall.openings.filter((o) => o.type === "window");
    const win = p.openingId ? wall.openings.find((o) => o.id === p.openingId) : [...windows].sort((a, b) => b.widthMm - a.widthMm)[0];
    if (!win) {
      state.issues.push(
        plannerWarning("OPENING_NOT_FOUND", `No window found on ${label} for "${cab.name}"; centering on the wall instead.`, {
          clientId: cab.clientId,
          wallId: wall.id,
        }),
      );
      desired = (lengthMm - cab.width) / 2;
    } else {
      desired = win.offsetMm + win.widthMm / 2 - cab.width / 2;
    }
  } else {
    desired = chainEnd.get(chainKey) ?? 0;
    explicit = false;
  }

  const openingsBlocked = openingBlockedIntervals(wall, band, state.cfg.openingSideClearanceMm);
  const blocked = [...openingsBlocked, ...occupiedOnWall(state, wall.id, band)];
  const free = subtractIntervals(lengthMm, blocked);
  const offsets = spanCandidates(free, cab.width, desired, obstacleEdgesAlongWall(state, wall, cab.depth));

  const make = (offset: number) =>
    footprintFromWallLocal(wall, { x0: offset, x1: offset + cab.width, z0: 0, z1: cab.depth, y0: elevation, y1: elevation + cab.height });

  let chosen: { offset: number; footprint: Footprint } | null = null;
  let firstHard: CheckResult["hard"] = null;
  for (const offset of offsets) {
    const fp = make(offset);
    const r = state.check(fp, { isCabinet: true, flat: false, wallAttached: true });
    if (!r.hard) {
      chosen = { offset, footprint: fp };
      break;
    }
    firstHard ??= r.hard;
  }

  if (!chosen) {
    const crossesOpening = openingsBlocked.some(([a, b]) => desired < b && desired + cab.width > a);
    const code: PlannerIssueCode = crossesOpening
      ? "CABINET_OVERLAPS_OPENING"
      : offsets.length === 0
        ? "CABINET_DOES_NOT_FIT_WALL"
        : (firstHard?.code ?? "PLACEMENT_UNRESOLVED");
    const detail = crossesOpening
      ? `crosses an opening on ${label} and no clear span of ${Math.round(cab.width)} mm remains`
      : offsets.length === 0
        ? `no clear span of ${Math.round(cab.width)} mm remains on ${label}`
        : (firstHard?.detail ?? "no valid position");
    state.issues.push(plannerError(code, `"${cab.name}" cannot be placed: ${detail}.`, { clientId: cab.clientId, wallId: wall.id }));
    return code;
  }

  if (explicit && Math.abs(chosen.offset - desired) > 1) {
    state.issues.push(
      plannerWarning(
        "CABINET_POSITION_ADJUSTED",
        `"${cab.name}" moved ${Math.round(Math.abs(chosen.offset - desired))} mm along ${label} to avoid an opening or another cabinet.`,
        { clientId: cab.clientId, wallId: wall.id },
      ),
    );
  }
  chainEnd.set(chainKey, chosen.offset + cab.width);

  const placement = { wallId: wall.id, offsetMm: chosen.offset, baseElevationMm: elevation, facing: "into-room" as const };
  const world = computeCabinetWorldPosition({ placement, wall, widthMm: cab.width, depthMm: cab.depth });
  const frame = getWallFrame(wall);
  state.addCabinetObstacle(cab.clientId, cab.name, chosen.footprint, wall, chosen.offset);
  state.targets.set(cab.clientId, {
    id: cab.clientId,
    kind: "cabinet",
    footprint: chosen.footprint,
    facing: frame.normal,
    rotationYDeg: rotationYDegFacing(frame.normal),
    wallSpan: { wallId: wall.id, x0: chosen.offset, x1: chosen.offset + cab.width, yMin: band.yMin, yMax: band.yMax },
  });

  return {
    clientId: cab.clientId,
    name: cab.name,
    type: cab.type,
    width: cab.width,
    height: cab.height,
    depth: cab.depth,
    posX: round2(world.posX),
    posY: round2(world.posY),
    posZ: round2(world.posZ),
    parameters: withCabinetWallPlacement(cabinetParameters(cab, plan), placement),
    placement: { kind: "wall", wallId: wall.id, offsetMm: chosen.offset, elevationMm: elevation },
    footprint: chosen.footprint,
    outline: footprintOutline(chosen.footprint),
  };
}

function resolveFreeCabinet(
  state: PlannerState,
  cab: PlannedCabinet & { placement: { kind: "free" } },
  plan: RoomDesignPlan,
): ResolvedCabinet | PlannerIssueCode {
  if (!isFloorMountedCabinetType(cab.type)) {
    state.issues.push(
      plannerError("CABINET_PLACEMENT_UNSUPPORTED", `"${cab.name}" is a wall cabinet and must be attached to a wall.`, {
        clientId: cab.clientId,
      }),
    );
    return "CABINET_PLACEMENT_UNSUPPORTED";
  }
  const p = cab.placement;
  let desired: Vec2Mm;
  const rel = p.relationship;
  if (rel?.kind === "in_front_of") {
    const target = state.targets.get(rel.targetClientId);
    if (!target) {
      state.issues.push(
        plannerError("RELATIONSHIP_TARGET_NOT_FOUND", `"${cab.name}" is placed relative to "${rel.targetClientId}", which is not in the plan or room.`, {
          clientId: cab.clientId,
        }),
      );
      return "RELATIONSHIP_TARGET_NOT_FOUND";
    }
    const gap = rel.gapMm ?? state.cfg.walkwayMm;
    const ext = extentAlong(target.footprint, target.facing);
    desired = add(target.footprint.center, target.facing, ext + gap + cab.depth / 2);
  } else if (rel?.kind === "center_in_room") {
    desired = state.ctx.room.centroidMm;
  } else {
    desired = p.positionMm!;
  }

  const make = (c: Candidate): Footprint => ({
    center: c.center,
    ux: { x: 1, z: 0 },
    uz: { x: 0, z: 1 },
    halfW: cab.width / 2,
    halfD: cab.depth / 2,
    yMin: 0,
    yMax: cab.height,
  });
  const res = state.search(state.ringCandidates(desired, 0), make, { isCabinet: true, flat: false, freeCabinet: true });
  if ("fail" in res) {
    const code = res.fail?.code ?? "PLACEMENT_UNRESOLVED";
    state.issues.push(plannerError(code, `"${cab.name}" cannot be placed: ${res.fail?.detail ?? "no valid position"}.`, { clientId: cab.clientId }));
    return code;
  }
  reportAdjustments(state, cab.clientId, cab.name, desired, res.pick.center, res.soft);

  const fp = res.footprint;
  state.addCabinetObstacle(cab.clientId, cab.name, fp, undefined, undefined);
  state.targets.set(cab.clientId, {
    id: cab.clientId,
    kind: "cabinet",
    footprint: fp,
    facing: { x: 0, z: 1 },
    rotationYDeg: rotationYDegFacing({ x: 0, z: 1 }),
  });
  return {
    clientId: cab.clientId,
    name: cab.name,
    type: cab.type,
    width: cab.width,
    height: cab.height,
    depth: cab.depth,
    posX: round2(fp.center.x - cab.width / 2),
    posY: 0,
    posZ: round2(fp.center.z - cab.depth / 2),
    parameters: cabinetParameters(cab, plan),
    placement: { kind: "free" },
    footprint: fp,
    outline: footprintOutline(fp),
  };
}

function reportAdjustments(
  state: PlannerState,
  clientId: string,
  name: string,
  desired: Vec2Mm,
  picked: Vec2Mm,
  soft: string | null,
): void {
  const moved = Math.hypot(picked.x - desired.x, picked.z - desired.z);
  if (moved > state.cfg.searchStepMm / 2) {
    state.issues.push(plannerWarning("PLACEMENT_ADJUSTED", `"${name}" moved ${Math.round(moved)} mm from its requested spot to a clear position.`, { clientId }));
  }
  if (soft) {
    state.issues.push(plannerWarning("TIGHT_CLEARANCE", `"${name}" has ${soft}.`, { clientId }));
  }
}

// ─── Scene assets ──────────────────────────────────────────────────────

function targetDeps(asset: PlannedSceneAsset): string[] {
  const p = asset.placement;
  if (p.kind === "wall") return p.alignToClientId ? [p.alignToClientId] : [];
  const rel = p.relationship;
  return rel && "targetClientId" in rel ? [rel.targetClientId] : [];
}

/** Stable topological order: an asset placed relative to another planned
 *  asset is resolved after its target. Returns the cycle members too. */
export function orderSceneAssets(assets: readonly PlannedSceneAsset[]): {
  ordered: PlannedSceneAsset[];
  cyclic: PlannedSceneAsset[];
} {
  const ids = new Set(assets.map((a) => a.clientId));
  const done = new Set<string>();
  const ordered: PlannedSceneAsset[] = [];
  let remaining = [...assets];
  while (remaining.length > 0) {
    const ready = remaining.filter((a) => targetDeps(a).every((d) => !ids.has(d) || done.has(d)));
    if (ready.length === 0) break;
    for (const a of ready) {
      done.add(a.clientId);
      ordered.push(a);
    }
    remaining = remaining.filter((a) => !done.has(a.clientId));
  }
  return { ordered, cyclic: remaining };
}

function lineCandidates(
  base: Vec2Mm,
  dir: Vec2Mm,
  distances: readonly number[],
  rotationYDeg: number,
): Candidate[] {
  return distances.map((d) => ({ center: roundPt(add(base, dir, d)), rotationYDeg }));
}

function range(from: number, to: number, step: number): number[] {
  const out: number[] = [];
  if (step === 0) return [from];
  const n = Math.floor((to - from) / step + 1e-9);
  for (let i = 0; i <= n; i++) out.push(from + i * step);
  return out;
}

/** Distances to try along a line: the requested one first, then closer
 *  (down to `min`), then slightly farther (up to `max`). Never empty. */
function distanceSweep(d0: number, min: number, max: number): number[] {
  const out = [d0];
  for (let d = d0 - 100; d >= Math.min(min, d0); d -= 100) out.push(d);
  for (let d = d0 + 100; d <= Math.min(max, d0 + 600); d += 100) out.push(d);
  return out;
}

/** Offsets along a wall ordered by distance from `desired`. */
function alongWallOffsets(desired: number, min: number, max: number, step: number): number[] {
  if (max < min) return [];
  const clamped = Math.min(Math.max(desired, min), max);
  const out = [clamped];
  for (let k = 1; k * step <= max - min + step; k++) {
    if (clamped + k * step <= max) out.push(clamped + k * step);
    if (clamped - k * step >= min) out.push(clamped - k * step);
  }
  return out;
}

function resolveFloorAsset(
  state: PlannerState,
  asset: PlannedSceneAsset,
  entry: PlanningAssetEntry,
  relationship: PlacementRelationship | undefined,
  positionMm: Vec2Mm | undefined,
  explicitRotation: number | undefined,
): ResolvedSceneAsset | PlannerIssueCode {
  const cfg = state.cfg;
  const halfW = entry.widthMm / 2;
  const halfD = entry.depthMm / 2;
  const subject: Subject = { isCabinet: false, flat: entry.flat };
  const make = (c: Candidate) =>
    footprintFromTransform({
      position: { x: c.center.x, y: 0, z: c.center.z },
      rotationYDeg: c.rotationYDeg,
      widthMm: entry.widthMm,
      depthMm: entry.depthMm,
      heightMm: entry.heightMm,
    });

  const fail = (code: PlannerIssueCode, message: string): PlannerIssueCode => {
    state.issues.push(plannerError(code, message, { clientId: asset.clientId, assetDefinitionId: entry.id }));
    return code;
  };
  const target = (id: string) => state.targets.get(id);

  let desired: Candidate | undefined;
  let candidates: Candidate[];

  const againstWall = (wallId: string, desiredX: number | undefined): Candidate[] | PlannerIssueCode => {
    const wall = state.walls.get(wallId);
    if (!wall) return fail("WALL_NOT_FOUND", `"${entry.name}" references wall "${wallId}", which does not exist in this room.`);
    const frame = getWallFrame(wall);
    const rot = rotationYDegFacing(frame.normal);
    const x = desiredX ?? frame.lengthMm / 2;
    const z = halfD + cfg.wallGapMm;
    const toWorld = (lx: number) => {
      const w = wallLocalToWorld(frame, { xMm: lx, yMm: 0, zMm: z });
      return { center: roundPt({ x: w.x, z: w.z }), rotationYDeg: rot };
    };
    const along = alongWallOffsets(x, halfW, frame.lengthMm - halfW, 50).map(toWorld);
    desired = toWorld(x);
    return [...along, ...state.ringCandidates(desired.center, rot)];
  };

  const rel = relationship;
  if (!rel) {
    desired = { center: positionMm!, rotationYDeg: explicitRotation ?? 0 };
    candidates = state.ringCandidates(desired.center, desired.rotationYDeg);
  } else if (rel.kind === "against_wall" || rel.kind === "center_on_wall") {
    let x: number | undefined;
    const wall = state.walls.get(rel.wallId);
    if (rel.kind === "against_wall" && wall) {
      const len = getWallFrame(wall).lengthMm;
      x = rel.offsetMm ?? (rel.anchor === "start" ? halfW : rel.anchor === "end" ? len - halfW : undefined);
    }
    const r = againstWall(rel.wallId, x);
    if (typeof r === "string") return r;
    candidates = r;
  } else if (rel.kind === "under_window") {
    const wall = state.walls.get(rel.wallId);
    let x: number | undefined;
    if (wall) {
      const win = rel.openingId
        ? wall.openings.find((o) => o.id === rel.openingId)
        : [...wall.openings.filter((o) => o.type === "window")].sort((a, b) => b.widthMm - a.widthMm)[0];
      if (win) x = win.offsetMm + win.widthMm / 2;
      else
        state.issues.push(
          plannerWarning("OPENING_NOT_FOUND", `No window found on ${state.wallLabel(wall.id)} for "${entry.name}"; centering on the wall.`, {
            clientId: asset.clientId,
          }),
        );
    }
    const r = againstWall(rel.wallId, x);
    if (typeof r === "string") return r;
    candidates = r;
  } else if (rel.kind === "face_wall") {
    const wall = state.walls.get(rel.wallId);
    if (!wall) return fail("WALL_NOT_FOUND", `"${entry.name}" references wall "${rel.wallId}", which does not exist in this room.`);
    const frame = getWallFrame(wall);
    // Face the centre of what is planned on that wall (media wall), else
    // the wall's midpoint.
    const spans = [...state.targets.values()].filter((t) => t.wallSpan?.wallId === wall.id).map((t) => t.wallSpan!);
    const anchorX = spans.length > 0 ? (Math.min(...spans.map((s) => s.x0)) + Math.max(...spans.map((s) => s.x1))) / 2 : frame.lengthMm / 2;
    const p0 = wallLocalToWorld(frame, { xMm: anchorX, yMm: 0, zMm: 0 });
    const base = { x: p0.x, z: p0.z };
    const rot = rotationYDegFacing({ x: -frame.normal.x, z: -frame.normal.z });
    const room = rayToPolygonEdge(add(base, frame.normal, 1), frame.normal, state.ctx.room.floorPolygonMm);
    const maxD = Math.max(300, (Number.isFinite(room) ? room : 6000) - 2 * halfD - cfg.wallGapMm - 100);
    const d0 = Math.min(rel.distanceMm ?? cfg.viewingDistanceMm, maxD);
    candidates = lineCandidates(base, frame.normal, distanceSweep(d0, 600, maxD).map((d) => d + halfD), rot);
    desired = candidates[0]!;
    candidates.push(...state.ringCandidates(desired.center, rot));
  } else if (rel.kind === "center_in_room") {
    desired = { center: state.ctx.room.centroidMm, rotationYDeg: explicitRotation ?? 0 };
    candidates = state.ringCandidates(desired.center, desired.rotationYDeg);
  } else {
    const t = target(rel.targetClientId);
    if (!t) {
      return fail(
        "RELATIONSHIP_TARGET_NOT_FOUND",
        `"${entry.name}" is placed relative to "${rel.targetClientId}", which is not placed in the plan or room.`,
      );
    }
    const f = t.facing;
    const T = t.footprint.center;
    const template = (rot: number) => make({ center: { x: 0, z: 0 }, rotationYDeg: rot });
    if (rel.kind === "face_target") {
      const rot = rotationYDegFacing({ x: -f.x, z: -f.z });
      const ext = extentAlong(t.footprint, f) + extentAlong(template(rot), f);
      const room = rayToPolygonEdge(add(T, f, extentAlong(t.footprint, f) + 1), f, state.ctx.room.floorPolygonMm);
      const maxD = Math.max(300, (Number.isFinite(room) ? room : 6000) - 2 * extentAlong(template(rot), f) - 100);
      const d0 = Math.min(rel.distanceMm ?? cfg.viewingDistanceMm, maxD);
      const ds = distanceSweep(d0, 450, maxD);
      candidates = lineCandidates(T, f, ds.map((d) => ext + d), rot);
      desired = candidates[0]!;
      candidates.push(...state.ringCandidates(desired.center, rot));
    } else if (rel.kind === "under") {
      desired = { center: roundPt(T), rotationYDeg: t.rotationYDeg };
      candidates = state.ringCandidates(desired.center, desired.rotationYDeg);
    } else {
      const rot = t.rotationYDeg;
      const right = { x: f.z, z: -f.x }; // viewer's right when facing the target's front
      const dirs: Record<"in_front_of" | "behind" | "left_of" | "right_of", Vec2Mm> = {
        in_front_of: f,
        behind: { x: -f.x, z: -f.z },
        right_of: right,
        left_of: { x: -right.x, z: -right.z },
      };
      const defaultGap = rel.kind === "in_front_of" ? cfg.inFrontGapMm : cfg.besideGapMm;
      const gap = rel.gapMm ?? defaultGap;
      const along = (kind: keyof typeof dirs, maxExtra: number): Candidate[] => {
        const dir = dirs[kind];
        const base = extentAlong(t.footprint, dir) + extentAlong(template(rot), dir);
        return lineCandidates(T, dir, range(base + gap, base + gap + maxExtra, 50), rot);
      };
      if (rel.kind === "near") {
        candidates = [
          ...along("right_of", 300),
          ...along("left_of", 300),
          ...along("in_front_of", 300),
          ...along("behind", 300),
        ];
      } else {
        candidates = along(rel.kind, 600);
      }
      desired = candidates[0]!;
      candidates.push(...state.ringCandidates(desired.center, rot));
    }
  }

  const res = state.search(candidates, make, subject);
  if ("fail" in res) {
    const hard = res.fail;
    return fail(hard?.code ?? "PLACEMENT_UNRESOLVED", `"${entry.name}" cannot be placed: ${hard?.detail ?? "no valid position"}.`);
  }
  reportAdjustments(state, asset.clientId, entry.name, (desired ?? candidates[0]!).center, res.pick.center, res.soft);

  const fp = res.footprint;
  const rotationYDeg = normalizeDeg(res.pick.rotationYDeg);
  state.obstacles.push({
    id: asset.clientId,
    kind: "asset",
    label: entry.name,
    footprint: fp,
    flat: entry.flat,
    floorStanding: true,
  });
  state.targets.set(asset.clientId, {
    id: asset.clientId,
    kind: "asset",
    footprint: fp,
    facing: { x: -fp.uz.x, z: -fp.uz.z },
    rotationYDeg,
  });
  return {
    clientId: asset.clientId,
    assetDefinitionId: entry.id,
    name: entry.name,
    category: entry.category,
    kind: entry.kind,
    flat: entry.flat,
    create: {
      assetDefinitionId: entry.id,
      positionMm: { x: res.pick.center.x, y: 0, z: res.pick.center.z },
      rotationDeg: { x: 0, y: rotationYDeg, z: 0 },
      placement: { mode: "free" },
    },
    footprint: fp,
    outline: footprintOutline(fp),
  };
}

function resolveWallAsset(
  state: PlannerState,
  asset: PlannedSceneAsset & { placement: { kind: "wall" } },
  entry: PlanningAssetEntry,
): ResolvedSceneAsset | PlannerIssueCode {
  const p = asset.placement;
  const fail = (code: PlannerIssueCode, message: string, wallId?: string): PlannerIssueCode => {
    state.issues.push(plannerError(code, message, { clientId: asset.clientId, assetDefinitionId: entry.id, ...(wallId ? { wallId } : {}) }));
    return code;
  };
  const wall = state.walls.get(p.wallId);
  if (!wall) return fail("WALL_NOT_FOUND", `"${entry.name}" references wall "${p.wallId}", which does not exist in this room.`, p.wallId);
  const label = state.wallLabel(wall.id);
  const frame = getWallFrame(wall);
  const lengthMm = frame.lengthMm;
  const halfW = entry.widthMm / 2;
  const elevation = p.elevationMm ?? state.cfg.wallAssetElevationMm;
  if (elevation + entry.heightMm > wall.heightMm + 1) {
    return fail("ASSET_EXCEEDS_WALL_HEIGHT", `"${entry.name}" does not fit below the top of ${label} at ${Math.round(elevation)} mm.`, wall.id);
  }
  if (entry.widthMm > lengthMm + 1) {
    return fail("PLACEMENT_UNRESOLVED", `"${entry.name}" is wider than ${label}.`, wall.id);
  }

  let desiredX = lengthMm / 2;
  if (p.offsetMm !== undefined) desiredX = p.offsetMm;
  else if (p.alignToClientId) {
    const t = state.targets.get(p.alignToClientId);
    if (!t) {
      return fail("RELATIONSHIP_TARGET_NOT_FOUND", `"${entry.name}" aligns to "${p.alignToClientId}", which is not placed in the plan or room.`);
    }
    desiredX = worldToWallLocal(frame, { x: t.footprint.center.x, y: 0, z: t.footprint.center.z }).xMm;
  } else if (p.anchor === "start") desiredX = halfW;
  else if (p.anchor === "end") desiredX = lengthMm - halfW;

  const band = { yMin: elevation, yMax: elevation + entry.heightMm };
  const openingsBlocked = openingBlockedIntervals(wall, band, state.cfg.openingSideClearanceMm);
  const free = subtractIntervals(lengthMm, [...openingsBlocked, ...occupiedOnWall(state, wall.id, band)]);
  const centers = spanCandidates(free, entry.widthMm, desiredX - halfW).map((o) => o + halfW);

  for (const x of centers) {
    const attachment = { wallId: wall.id, localPositionMm: { x, y: elevation, z: 0 } };
    const t = resolveWithWall({
      attachment,
      definition: { dimensionsMm: { widthMm: entry.widthMm, heightMm: entry.heightMm, depthMm: entry.depthMm } },
      wall,
    });
    const fp = footprintFromTransform({
      position: t.positionMm,
      rotationYDeg: t.rotationDeg.y,
      widthMm: entry.widthMm,
      depthMm: entry.depthMm,
      heightMm: entry.heightMm,
    });
    const r = state.check(fp, { isCabinet: false, flat: false, wallAttached: true });
    if (r.hard) continue;
    if (Math.abs(x - desiredX) > 1 && (p.offsetMm !== undefined || p.alignToClientId)) {
      state.issues.push(
        plannerWarning("PLACEMENT_ADJUSTED", `"${entry.name}" moved ${Math.round(Math.abs(x - desiredX))} mm along ${label} to a clear spot.`, {
          clientId: asset.clientId,
        }),
      );
    }
    const rotationYDeg = normalizeDeg(t.rotationDeg.y);
    state.obstacles.push({ id: asset.clientId, kind: "asset", label: entry.name, footprint: fp, flat: false, floorStanding: elevation < 50 });
    state.targets.set(asset.clientId, {
      id: asset.clientId,
      kind: "asset",
      footprint: fp,
      facing: frame.normal,
      rotationYDeg,
      wallSpan: { wallId: wall.id, x0: x - halfW, x1: x + halfW, yMin: band.yMin, yMax: band.yMax },
    });
    return {
      clientId: asset.clientId,
      assetDefinitionId: entry.id,
      name: entry.name,
      category: entry.category,
      kind: entry.kind,
      flat: false,
      wallId: wall.id,
      create: {
        assetDefinitionId: entry.id,
        positionMm: { x: round2(t.positionMm.x), y: round2(t.positionMm.y), z: round2(t.positionMm.z) },
        rotationDeg: { x: 0, y: rotationYDeg, z: 0 },
        placement: { mode: "wall", wall: attachment },
      },
      footprint: fp,
      outline: footprintOutline(fp),
    };
  }

  const crosses = openingsBlocked.some(([a, b]) => desiredX - halfW < b && desiredX + halfW > a);
  return fail(
    crosses ? "ASSET_OVERLAPS_OPENING" : "PLACEMENT_UNRESOLVED",
    `"${entry.name}" cannot be hung on ${label}: ${crosses ? "it crosses an opening and " : ""}no clear wall span remains.`,
    wall.id,
  );
}

function resolveSceneAsset(
  state: PlannerState,
  asset: PlannedSceneAsset,
  entry: PlanningAssetEntry,
): ResolvedSceneAsset | PlannerIssueCode {
  const p = asset.placement;
  if (entry.mount === "wall" && p.kind === "floor") {
    state.issues.push(
      plannerError("ASSET_PLACEMENT_UNSUPPORTED", `"${entry.name}" is a wall-mounted asset and cannot stand on the floor.`, {
        clientId: asset.clientId,
        assetDefinitionId: entry.id,
      }),
    );
    return "ASSET_PLACEMENT_UNSUPPORTED";
  }
  if (p.kind === "wall") {
    if (entry.mount === "floor") {
      // Floor furniture requested "on" a wall → stand it against the wall.
      state.issues.push(
        plannerWarning("ASSET_PLACEMENT_CONVERTED", `"${entry.name}" stands on the floor; placed against the wall instead of hung on it.`, {
          clientId: asset.clientId,
          assetDefinitionId: entry.id,
        }),
      );
      return resolveFloorAsset(
        state,
        asset,
        entry,
        { kind: "against_wall", wallId: p.wallId, ...(p.offsetMm !== undefined ? { offsetMm: p.offsetMm } : {}) },
        undefined,
        undefined,
      );
    }
    return resolveWallAsset(state, asset as PlannedSceneAsset & { placement: { kind: "wall" } }, entry);
  }
  return resolveFloorAsset(state, asset, entry, p.relationship, p.positionMm, p.rotationYDeg);
}

// ─── Entry point ───────────────────────────────────────────────────────

export function resolveRoomDesignPlan(input: ResolveRoomDesignInput): RoomDesignResolution {
  const cfg = resolvePlanningClearances(input.clearances);
  const state = new PlannerState(input.context, cfg);
  const plan = input.plan;
  const catalog = new Map(input.catalog.map((e) => [e.id, e]));

  const cabinets: ResolvedCabinet[] = [];
  const sceneAssets: ResolvedSceneAsset[] = [];
  const unresolved: UnresolvedPlanItem[] = [];

  if (plan.cabinets.length === 0 && plan.sceneAssets.length === 0) {
    state.issues.push(plannerError("EMPTY_PLAN", "The design contains no cabinets or scene assets to apply."));
  }

  for (const op of plan.architectureOperations) {
    state.issues.push(
      plannerWarning(
        "ARCHITECTURE_OPERATION_DEFERRED",
        `Room-shape change "${op.kind}" was not applied — edit walls and openings in the Room Architecture editor.`,
      ),
    );
  }

  // Wall cabinets first (plan order), then free cabinets.
  const chainEnd = new Map<string, number>();
  const ordered = [
    ...plan.cabinets.filter((c) => c.placement.kind === "wall"),
    ...plan.cabinets.filter((c) => c.placement.kind === "free"),
  ];
  for (const cab of ordered) {
    const r =
      cab.placement.kind === "wall"
        ? resolveWallCabinet(state, cab as PlannedCabinet & { placement: { kind: "wall" } }, plan, chainEnd)
        : resolveFreeCabinet(state, cab as PlannedCabinet & { placement: { kind: "free" } }, plan);
    if (typeof r === "string") unresolved.push({ clientId: cab.clientId, itemType: "cabinet", name: cab.name, code: r });
    else cabinets.push(r);
  }

  const { ordered: assetOrder, cyclic } = orderSceneAssets(plan.sceneAssets);
  for (const a of cyclic) {
    state.issues.push(
      plannerError("RELATIONSHIP_CYCLE", `Scene asset "${a.clientId}" is part of a circular placement relationship.`, { clientId: a.clientId }),
    );
    unresolved.push({ clientId: a.clientId, itemType: "sceneAsset", name: a.clientId, code: "RELATIONSHIP_CYCLE" });
  }
  for (const asset of assetOrder) {
    const entry = catalog.get(asset.assetDefinitionId);
    if (!entry) {
      state.issues.push(
        plannerError(
          "ASSET_DEFINITION_NOT_FOUND",
          `Plan item "${asset.clientId}" references an asset that is not available in this organization's library.`,
          { clientId: asset.clientId, assetDefinitionId: asset.assetDefinitionId },
        ),
      );
      unresolved.push({ clientId: asset.clientId, itemType: "sceneAsset", name: asset.clientId, code: "ASSET_DEFINITION_NOT_FOUND" });
      continue;
    }
    const r = resolveSceneAsset(state, asset, entry);
    if (typeof r === "string") unresolved.push({ clientId: asset.clientId, itemType: "sceneAsset", name: entry.name, code: r });
    else sceneAssets.push(r);
  }

  const errorCount = state.issues.filter((i) => i.severity === "error").length;
  const warningCount = state.issues.length - errorCount;
  const wallsUsed = [
    ...new Set([
      ...cabinets.flatMap((c) => (c.placement.kind === "wall" ? [c.placement.wallId] : [])),
      ...sceneAssets.flatMap((a) => (a.wallId ? [a.wallId] : [])),
    ]),
  ];
  return {
    plan,
    cabinets,
    sceneAssets,
    unresolved,
    issues: state.issues,
    summary: {
      cabinetCount: cabinets.length,
      sceneAssetCount: sceneAssets.length,
      wallsUsed,
      unavailableAssets: plan.unavailableAssets,
      errorCount,
      warningCount,
      canApply: errorCount === 0 && cabinets.length + sceneAssets.length > 0,
    },
  };
}

/** Removes plan items by clientId (preview "remove item" action). Items
 *  that targeted a removed item keep their reference and will report
 *  RELATIONSHIP_TARGET_NOT_FOUND on re-resolution — never silently moved. */
export function removePlanItems(plan: RoomDesignPlan, clientIds: readonly string[]): RoomDesignPlan {
  const drop = new Set(clientIds);
  return {
    ...plan,
    cabinets: plan.cabinets.filter((c) => !drop.has(c.clientId)),
    sceneAssets: plan.sceneAssets.filter((a) => !drop.has(a.clientId)),
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
