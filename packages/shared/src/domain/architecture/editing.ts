import type { RoomArchitecture, Vec2Mm, WallDefinition, WallOpening } from "./types";
import { ROOM_ARCHITECTURE_SCHEMA_VERSION } from "./types";
import { getWallFrame, getWallLengthMm } from "./wall-math";
import { WALL_CONNECTION_TOLERANCE_MM } from "./validation";

// Topology-safe architecture editing — pure functions, no persistence.
//
// The persisted model stores every wall independently, so a room corner is
// physically two values: wall[i].endMm and wall[i+1].startMm. This module
// treats those as ONE logical corner when (and only when) they are
// consecutive in the wall list AND within WALL_CONNECTION_TOLERANCE_MM.
// Editing a corner moves every endpoint that belongs to it, so a normal
// drag never opens a gap. Non-consecutive or farther-apart endpoints are
// NEVER guessed into a connection.
//
// Wall ids are durable references (openings, Cabinet.parameters.
// wallPlacement.wallId, SceneAsset wall attachments). Every geometric edit
// here keeps wall ids stable; wall-local offsets (openings, attachments)
// are preserved as-is. Destructive edits (split / delete / replace) take
// the caller's reference list and REFUSE rather than leave a dangling id.

export { WALL_CONNECTION_TOLERANCE_MM };

/** Shortest wall any edit may produce (mm). */
export const MIN_WALL_LENGTH_MM = 10;

export type WallEndpoint = "start" | "end";

export interface WallEndpointRef {
  wallId: string;
  endpoint: WallEndpoint;
}

/** One logical corner. `connected` corners own two endpoints (A.end +
 *  B.start); dangling endpoints of an open footprint own one. */
export interface ArchitectureCorner {
  id: string;
  pointMm: Vec2Mm;
  refs: WallEndpointRef[];
  connected: boolean;
}

/** Something durable that points at a wall by id. `spanMm` is the
 *  wall-local X range it occupies, when known. */
export interface WallReference {
  kind: "cabinet" | "sceneAsset";
  id: string;
  label: string;
  wallId: string;
  spanMm?: { startMm: number; endMm: number };
}

export type ArchitectureEditErrorCode =
  | "UNKNOWN_WALL"
  | "UNKNOWN_CORNER"
  | "INVALID_VALUE"
  | "WALL_TOO_SHORT"
  | "SPLIT_OUT_OF_RANGE"
  | "SPLIT_CROSSES_OPENING"
  | "WALL_REFERENCED"
  | "RECONNECT_AMBIGUOUS"
  | "EMPTY_CHAIN";

export type ArchitectureEditResult =
  | { ok: true; architecture: RoomArchitecture }
  | {
      ok: false;
      code: ArchitectureEditErrorCode;
      message: string;
      /** Ids involved (walls, openings, or referencing objects). */
      details?: string[];
    };

function fail(
  code: ArchitectureEditErrorCode,
  message: string,
  details?: string[],
): ArchitectureEditResult {
  return details ? { ok: false, code, message, details } : { ok: false, code, message };
}

const dist = (a: Vec2Mm, b: Vec2Mm) => Math.hypot(a.x - b.x, a.z - b.z);
const pt = (p: Vec2Mm): Vec2Mm => ({ x: p.x, z: p.z });

// ─── Corners ──────────────────────────────────────────────────────────

/** All logical corners, in wall order. Deterministic ids:
 *  `corner:<wallId>:end` (connected or dangling end) and
 *  `corner:<wallId>:start` (only for a dangling start). */
export function listCorners(architecture: RoomArchitecture): ArchitectureCorner[] {
  const walls = architecture.walls;
  const n = walls.length;
  const corners: ArchitectureCorner[] = [];
  const startClaimed = new Set<number>();
  for (let i = 0; i < n; i++) {
    const wall = walls[i]!;
    const j = (i + 1) % n;
    const next = walls[j]!;
    if (j !== i && dist(wall.endMm, next.startMm) <= WALL_CONNECTION_TOLERANCE_MM) {
      corners.push({
        id: `corner:${wall.id}:end`,
        pointMm: pt(wall.endMm),
        refs: [
          { wallId: wall.id, endpoint: "end" },
          { wallId: next.id, endpoint: "start" },
        ],
        connected: true,
      });
      startClaimed.add(j);
    } else {
      corners.push({
        id: `corner:${wall.id}:end`,
        pointMm: pt(wall.endMm),
        refs: [{ wallId: wall.id, endpoint: "end" }],
        connected: false,
      });
    }
  }
  for (let i = 0; i < n; i++) {
    if (startClaimed.has(i)) continue;
    const wall = walls[i]!;
    corners.push({
      id: `corner:${wall.id}:start`,
      pointMm: pt(wall.startMm),
      refs: [{ wallId: wall.id, endpoint: "start" }],
      connected: false,
    });
  }
  return corners;
}

/** The logical corner that owns a wall endpoint. */
export function findCornerForEndpoint(
  architecture: RoomArchitecture,
  wallId: string,
  endpoint: WallEndpoint,
): ArchitectureCorner | null {
  return (
    listCorners(architecture).find((c) =>
      c.refs.some((r) => r.wallId === wallId && r.endpoint === endpoint),
    ) ?? null
  );
}

/** True when every consecutive endpoint pair is a connected corner. */
export function isArchitectureClosed(architecture: RoomArchitecture): boolean {
  const n = architecture.walls.length;
  if (n < 3) return false;
  return listCorners(architecture).every((c) => c.connected);
}

function applyEndpointMoves(
  architecture: RoomArchitecture,
  moves: Array<{ ref: WallEndpointRef; pointMm: Vec2Mm }>,
): ArchitectureEditResult {
  const touched = new Set<string>();
  const walls = architecture.walls.map((w) => {
    const mine = moves.filter((m) => m.ref.wallId === w.id);
    if (mine.length === 0) return w;
    touched.add(w.id);
    const next: WallDefinition = { ...w, startMm: pt(w.startMm), endMm: pt(w.endMm) };
    for (const m of mine) {
      if (m.ref.endpoint === "start") next.startMm = pt(m.pointMm);
      else next.endMm = pt(m.pointMm);
    }
    return next;
  });
  const tooShort = walls.filter(
    (w) => touched.has(w.id) && getWallLengthMm(w) < MIN_WALL_LENGTH_MM,
  );
  if (tooShort.length > 0) {
    return fail(
      "WALL_TOO_SHORT",
      `That edit would make ${tooShort.length === 1 ? "a wall" : "walls"} shorter than ${MIN_WALL_LENGTH_MM} mm.`,
      tooShort.map((w) => w.id),
    );
  }
  return { ok: true, architecture: { ...architecture, walls } };
}

function isFinitePoint(p: Vec2Mm): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.z);
}

/** Moves a logical corner — every endpoint it owns moves together. */
export function moveCorner(
  architecture: RoomArchitecture,
  cornerId: string,
  pointMm: Vec2Mm,
): ArchitectureEditResult {
  if (!isFinitePoint(pointMm)) return fail("INVALID_VALUE", "Corner position must be a finite point.");
  const corner = listCorners(architecture).find((c) => c.id === cornerId);
  if (!corner) return fail("UNKNOWN_CORNER", `Unknown corner "${cornerId}".`);
  return applyEndpointMoves(
    architecture,
    corner.refs.map((ref) => ({ ref, pointMm })),
  );
}

/** Moves one wall endpoint; a connected neighbour endpoint follows. */
export function moveWallEndpoint(
  architecture: RoomArchitecture,
  wallId: string,
  endpoint: WallEndpoint,
  pointMm: Vec2Mm,
): ArchitectureEditResult {
  if (!architecture.walls.some((w) => w.id === wallId)) {
    return fail("UNKNOWN_WALL", `Unknown wall "${wallId}".`);
  }
  const corner = findCornerForEndpoint(architecture, wallId, endpoint);
  if (!corner) return fail("UNKNOWN_CORNER", `No corner for ${wallId} ${endpoint}.`);
  return moveCorner(architecture, corner.id, pointMm);
}

export const moveWallStart = (a: RoomArchitecture, wallId: string, p: Vec2Mm) =>
  moveWallEndpoint(a, wallId, "start", p);
export const moveWallEnd = (a: RoomArchitecture, wallId: string, p: Vec2Mm) =>
  moveWallEndpoint(a, wallId, "end", p);

/** Translates a wall along its own normal by `distanceMm` (positive =
 *  inward normal). Orientation and length are preserved; connected
 *  neighbour endpoints follow so the footprint stays closed. */
export function moveWallParallel(
  architecture: RoomArchitecture,
  wallId: string,
  distanceMm: number,
): ArchitectureEditResult {
  const wall = architecture.walls.find((w) => w.id === wallId);
  if (!wall) return fail("UNKNOWN_WALL", `Unknown wall "${wallId}".`);
  if (!Number.isFinite(distanceMm)) return fail("INVALID_VALUE", "Move distance must be finite.");
  const frame = getWallFrame(wall);
  const d = { x: frame.normal.x * distanceMm, z: frame.normal.z * distanceMm };
  const startCorner = findCornerForEndpoint(architecture, wallId, "start")!;
  const endCorner = findCornerForEndpoint(architecture, wallId, "end")!;
  const newStart = { x: wall.startMm.x + d.x, z: wall.startMm.z + d.z };
  const newEnd = { x: wall.endMm.x + d.x, z: wall.endMm.z + d.z };
  return applyEndpointMoves(architecture, [
    ...startCorner.refs.map((ref) => ({ ref, pointMm: newStart })),
    ...endCorner.refs.map((ref) => ({ ref, pointMm: newEnd })),
  ]);
}

/** Parallel move from an arbitrary drag vector — only its component along
 *  the wall normal is used (the wall never slides or rotates). */
export function moveWallParallelByVector(
  architecture: RoomArchitecture,
  wallId: string,
  deltaMm: Vec2Mm,
): ArchitectureEditResult {
  const wall = architecture.walls.find((w) => w.id === wallId);
  if (!wall) return fail("UNKNOWN_WALL", `Unknown wall "${wallId}".`);
  const n = getWallFrame(wall).normal;
  return moveWallParallel(architecture, wallId, deltaMm.x * n.x + deltaMm.z * n.z);
}

// ─── Exact length / angle ─────────────────────────────────────────────

/** Wall angle in degrees, [0, 360), measured from +X toward +Z. */
export function getWallAngleDeg(wall: Pick<WallDefinition, "startMm" | "endMm">): number {
  const deg = (getWallFrame(wall).angleRad * 180) / Math.PI;
  const norm = ((deg % 360) + 360) % 360;
  return Math.abs(norm - 360) < 1e-9 ? 0 : norm;
}

/** Sets wall length. ANCHOR = START: the end point moves along the
 *  current wall direction (connected next wall's start follows). */
export function setWallLength(
  architecture: RoomArchitecture,
  wallId: string,
  lengthMm: number,
): ArchitectureEditResult {
  const wall = architecture.walls.find((w) => w.id === wallId);
  if (!wall) return fail("UNKNOWN_WALL", `Unknown wall "${wallId}".`);
  if (!Number.isFinite(lengthMm)) return fail("INVALID_VALUE", "Length must be a number.");
  if (lengthMm < MIN_WALL_LENGTH_MM) {
    return fail("WALL_TOO_SHORT", `Wall length must be at least ${MIN_WALL_LENGTH_MM} mm.`, [wallId]);
  }
  const t = getWallFrame(wall).tangent;
  return moveWallEndpoint(architecture, wallId, "end", {
    x: wall.startMm.x + t.x * lengthMm,
    z: wall.startMm.z + t.z * lengthMm,
  });
}

/** Sets wall angle. ANCHOR = START: the end rotates around the start and
 *  the current length is preserved (connected next wall's start follows). */
export function setWallAngle(
  architecture: RoomArchitecture,
  wallId: string,
  angleDeg: number,
): ArchitectureEditResult {
  const wall = architecture.walls.find((w) => w.id === wallId);
  if (!wall) return fail("UNKNOWN_WALL", `Unknown wall "${wallId}".`);
  if (!Number.isFinite(angleDeg)) return fail("INVALID_VALUE", "Angle must be a number.");
  const len = getWallLengthMm(wall);
  if (len < MIN_WALL_LENGTH_MM) {
    return fail("WALL_TOO_SHORT", "Set the wall length before its angle.", [wallId]);
  }
  const rad = (angleDeg * Math.PI) / 180;
  return moveWallEndpoint(architecture, wallId, "end", {
    x: wall.startMm.x + Math.cos(rad) * len,
    z: wall.startMm.z + Math.sin(rad) * len,
  });
}

// ─── Split ────────────────────────────────────────────────────────────

/** Next unused `wall:custom:N` id. `reserved` ids (e.g. walls about to be
 *  replaced) are skipped too, so a new wall can never inherit an old id
 *  that a cabinet still points at. */
export function nextCustomWallId(
  architecture: RoomArchitecture,
  reserved: Iterable<string> = [],
): string {
  const taken = new Set([...architecture.walls.map((w) => w.id), ...reserved]);
  let i = 1;
  while (taken.has(`wall:custom:${i}`)) i++;
  return `wall:custom:${i}`;
}

/**
 * Splits a wall at `offsetMm` (wall-local X from its start).
 *
 *   · Wall A keeps the ORIGINAL id and runs start → split point, so
 *     everything fully before the split keeps a valid reference untouched.
 *   · Wall B gets a fresh id and runs split point → original end.
 *   · Openings fully before → A; fully after → B (offset − split);
 *     an opening CROSSING the split blocks the split.
 *   · Cabinets fully before the split stay on A (no write needed). Any
 *     cabinet after / across the split, and ANY wall-attached scene asset
 *     on this wall (width unknown here), blocks the split — references are
 *     never silently re-pointed.
 */
export function splitWall(
  architecture: RoomArchitecture,
  wallId: string,
  offsetMm: number,
  references: WallReference[] = [],
): ArchitectureEditResult {
  const idx = architecture.walls.findIndex((w) => w.id === wallId);
  if (idx < 0) return fail("UNKNOWN_WALL", `Unknown wall "${wallId}".`);
  const wall = architecture.walls[idx]!;
  const len = getWallLengthMm(wall);
  if (!Number.isFinite(offsetMm) || offsetMm < MIN_WALL_LENGTH_MM || offsetMm > len - MIN_WALL_LENGTH_MM) {
    return fail(
      "SPLIT_OUT_OF_RANGE",
      `Split point must be between ${MIN_WALL_LENGTH_MM} and ${Math.max(0, Math.floor(len - MIN_WALL_LENGTH_MM))} mm along the wall.`,
      [wallId],
    );
  }

  const crossing = wall.openings.filter(
    (o) => o.offsetMm < offsetMm && o.offsetMm + o.widthMm > offsetMm,
  );
  if (crossing.length > 0) {
    return fail(
      "SPLIT_CROSSES_OPENING",
      `The split point crosses ${crossing.length === 1 ? "an opening" : `${crossing.length} openings`}. Move the split or the opening first.`,
      crossing.map((o) => o.id),
    );
  }

  const blocking = references.filter((r) => {
    if (r.wallId !== wallId) return false;
    if (r.kind === "sceneAsset" || !r.spanMm) return true;
    return r.spanMm.endMm > offsetMm; // after or across the split
  });
  if (blocking.length > 0) {
    return fail(
      "WALL_REFERENCED",
      `${describeRefs(blocking)} attached past the split point. Split only where everything attached sits before the split, or move/detach those items first.`,
      blocking.map((r) => r.id),
    );
  }

  const t = getWallFrame(wall).tangent;
  const p = { x: wall.startMm.x + t.x * offsetMm, z: wall.startMm.z + t.z * offsetMm };
  const before: WallOpening[] = [];
  const after: WallOpening[] = [];
  for (const o of wall.openings) {
    if (o.offsetMm + o.widthMm <= offsetMm) before.push(o);
    else after.push({ ...o, offsetMm: o.offsetMm - offsetMm });
  }
  const a: WallDefinition = { ...wall, startMm: pt(wall.startMm), endMm: pt(p), openings: before };
  const b: WallDefinition = {
    id: nextCustomWallId(architecture),
    startMm: pt(p),
    endMm: pt(wall.endMm),
    heightMm: wall.heightMm,
    thicknessMm: wall.thicknessMm,
    openings: after,
  };
  const walls = [...architecture.walls];
  walls.splice(idx, 1, a, b);
  return { ok: true, architecture: { ...architecture, walls } };
}

// ─── Delete ───────────────────────────────────────────────────────────

export type DeleteWallMode = "reconnect" | "leave-gap";

/**
 * Deletes a wall. Refuses when anything references it.
 *
 *   · "leave-gap"  — removes the wall only; the footprint opens.
 *   · "reconnect"  — the previous and next walls are extended/trimmed
 *     along their OWN lines to their intersection, closing the footprint
 *     with one fewer wall. Refused as RECONNECT_AMBIGUOUS (caller must
 *     choose "leave-gap" explicitly) when the neighbours aren't connected,
 *     are parallel, the intersection lies behind either wall, or reaching
 *     it would move a corner by more than twice the deleted wall's length.
 */
export function deleteWall(
  architecture: RoomArchitecture,
  wallId: string,
  mode: DeleteWallMode,
  references: WallReference[] = [],
): ArchitectureEditResult {
  const walls = architecture.walls;
  const idx = walls.findIndex((w) => w.id === wallId);
  if (idx < 0) return fail("UNKNOWN_WALL", `Unknown wall "${wallId}".`);
  const wall = walls[idx]!;

  const refs = references.filter((r) => r.wallId === wallId);
  if (refs.length > 0) {
    return fail(
      "WALL_REFERENCED",
      `${describeRefs(refs)} attached to this wall. Move or detach them before deleting it.`,
      refs.map((r) => r.id),
    );
  }

  const remaining = walls.filter((w) => w.id !== wallId);
  if (mode === "leave-gap") {
    return { ok: true, architecture: { ...architecture, walls: remaining } };
  }

  const n = walls.length;
  if (n < 4) {
    return fail(
      "RECONNECT_AMBIGUOUS",
      "Too few walls to reconnect — a room needs at least 3 walls. Delete leaving a gap instead.",
      [wallId],
    );
  }
  const prev = walls[(idx - 1 + n) % n]!;
  const next = walls[(idx + 1) % n]!;
  const prevConnected = dist(prev.endMm, wall.startMm) <= WALL_CONNECTION_TOLERANCE_MM;
  const nextConnected = dist(wall.endMm, next.startMm) <= WALL_CONNECTION_TOLERANCE_MM;
  if (!prevConnected || !nextConnected) {
    return fail(
      "RECONNECT_AMBIGUOUS",
      "This wall isn't connected on both ends, so there's nothing to reconnect. Delete leaving a gap instead.",
      [wallId],
    );
  }

  const r = { x: prev.endMm.x - prev.startMm.x, z: prev.endMm.z - prev.startMm.z };
  const s = { x: next.endMm.x - next.startMm.x, z: next.endMm.z - next.startMm.z };
  const denom = r.x * s.z - r.z * s.x;
  const lenR = Math.hypot(r.x, r.z);
  const lenS = Math.hypot(s.x, s.z);
  if (lenR === 0 || lenS === 0 || Math.abs(denom) < 1e-6 * lenR * lenS) {
    return fail(
      "RECONNECT_AMBIGUOUS",
      "The neighbouring walls are parallel, so they can't meet. Delete leaving a gap instead.",
      [prev.id, next.id],
    );
  }
  const q = { x: next.startMm.x - prev.startMm.x, z: next.startMm.z - prev.startMm.z };
  const tPrev = (q.x * s.z - q.z * s.x) / denom; // along prev from its start
  const tNext = (q.x * r.z - q.z * r.x) / denom; // along next from its start
  const x = { x: prev.startMm.x + r.x * tPrev, z: prev.startMm.z + r.z * tPrev };
  const deletedLen = getWallLengthMm(wall);
  const maxMove = Math.max(2 * deletedLen, MIN_WALL_LENGTH_MM);
  if (
    tPrev <= 0 ||
    tNext >= 1 ||
    dist(x, prev.endMm) > maxMove ||
    dist(x, next.startMm) > maxMove
  ) {
    return fail(
      "RECONNECT_AMBIGUOUS",
      "Reconnecting would noticeably distort the neighbouring walls. Delete leaving a gap instead, then adjust corners by hand.",
      [prev.id, next.id],
    );
  }

  const healed = remaining.map((w) => {
    if (w.id === prev.id && w.id === next.id) return { ...w, endMm: pt(x), startMm: pt(x) };
    if (w.id === prev.id) return { ...w, endMm: pt(x) };
    if (w.id === next.id) return { ...w, startMm: pt(x) };
    return w;
  });
  const tooShort = healed.filter(
    (w) => (w.id === prev.id || w.id === next.id) && getWallLengthMm(w) < MIN_WALL_LENGTH_MM,
  );
  if (tooShort.length > 0) {
    return fail(
      "RECONNECT_AMBIGUOUS",
      "Reconnecting would collapse a neighbouring wall. Delete leaving a gap instead.",
      tooShort.map((w) => w.id),
    );
  }
  return { ok: true, architecture: { ...architecture, walls: healed } };
}

// ─── Replace (presets / room outline) ─────────────────────────────────

/** Replaces the full wall list. Refuses when a wall that disappears is
 *  still referenced; openings on disappearing walls are reported via
 *  `lostOpeningCount` so the UI can confirm first. */
export function replaceWalls(
  architecture: RoomArchitecture,
  walls: WallDefinition[],
  references: WallReference[] = [],
): ArchitectureEditResult {
  const keep = new Set(walls.map((w) => w.id));
  const removed = architecture.walls.filter((w) => !keep.has(w.id)).map((w) => w.id);
  const blocking = references.filter((r) => removed.includes(r.wallId));
  if (blocking.length > 0) {
    return fail(
      "WALL_REFERENCED",
      `${describeRefs(blocking)} attached to walls this would remove. Move or detach them first.`,
      blocking.map((r) => r.id),
    );
  }
  return {
    ok: true,
    architecture: { ...architecture, schemaVersion: ROOM_ARCHITECTURE_SCHEMA_VERSION, walls },
  };
}

/** Openings that would be lost if `walls` replaced the current list. */
export function lostOpeningCount(architecture: RoomArchitecture, walls: WallDefinition[]): number {
  const keep = new Set(walls.map((w) => w.id));
  return architecture.walls
    .filter((w) => !keep.has(w.id))
    .reduce((n, w) => n + w.openings.length, 0);
}

function describeRefs(refs: WallReference[]): string {
  const cabs = refs.filter((r) => r.kind === "cabinet").length;
  const assets = refs.filter((r) => r.kind === "sceneAsset").length;
  const parts: string[] = [];
  if (cabs) parts.push(`${cabs} cabinet${cabs === 1 ? "" : "s"}`);
  if (assets) parts.push(`${assets} scene asset${assets === 1 ? "" : "s"}`);
  const subject = parts.join(" and ");
  return `${subject} ${refs.length === 1 ? "is" : "are"}`;
}
