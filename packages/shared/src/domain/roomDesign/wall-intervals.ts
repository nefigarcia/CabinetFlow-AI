import type { WallDefinition, WallOpening } from "../architecture/types";
import { getWallLengthMm } from "../architecture/wall-math";

// Usable wall intervals — deterministic opening subtraction.
//
//   wall   0 ───────────────────────────────── 5000
//   door        1000 ──── 1900
//   window                       2800 ──────── 4000
//   usable 0–1000 · 1900–2800 · 4000–5000
//
// Only openings whose vertical extent overlaps the requested band block
// it: a base cabinet (0–900) under a window with a 1000 mm sill is fine,
// an upper cabinet (1400–2150) crossing the same window is not.
//
// Intervals are wall-local X in millimeters, sorted, non-overlapping.

export type Interval = [start: number, end: number];

export interface VerticalBand {
  yMin: number;
  yMax: number;
}

/** Vertical extent of an opening above the floor (mm). */
export function openingVerticalExtent(opening: WallOpening): VerticalBand {
  const sill =
    opening.type === "door" ? 0 : opening.type === "window" ? opening.sillHeightMm : (opening.sillHeightMm ?? 0);
  return { yMin: sill, yMax: sill + opening.heightMm };
}

export function bandsOverlap(a: VerticalBand, b: VerticalBand, eps = 1): boolean {
  return a.yMin < b.yMax - eps && b.yMin < a.yMax - eps;
}

/** Merges overlapping / touching intervals and clips them to [0, length]. */
export function mergeIntervals(intervals: readonly Interval[], lengthMm: number): Interval[] {
  const clipped = intervals
    .map(([a, b]) => [Math.max(0, Math.min(a, b)), Math.min(lengthMm, Math.max(a, b))] as Interval)
    .filter(([a, b]) => b > a)
    .sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const out: Interval[] = [];
  for (const iv of clipped) {
    const last = out[out.length - 1];
    if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
    else out.push([iv[0], iv[1]]);
  }
  return out;
}

/** Complement of `blocked` within [0, length], dropping spans shorter
 *  than `minLengthMm`. */
export function subtractIntervals(
  lengthMm: number,
  blocked: readonly Interval[],
  minLengthMm = 0,
): Interval[] {
  const merged = mergeIntervals(blocked, lengthMm);
  const out: Interval[] = [];
  let cursor = 0;
  for (const [a, b] of merged) {
    if (a > cursor) out.push([cursor, a]);
    cursor = Math.max(cursor, b);
  }
  if (cursor < lengthMm) out.push([cursor, lengthMm]);
  return out.filter(([a, b]) => b - a >= minLengthMm - 1e-6);
}

/** Wall-local X spans blocked by openings within `band`, widened by
 *  `sideClearanceMm` on each side. */
export function openingBlockedIntervals(
  wall: Pick<WallDefinition, "openings">,
  band: VerticalBand,
  sideClearanceMm = 0,
): Interval[] {
  return wall.openings
    .filter((o) => bandsOverlap(openingVerticalExtent(o), band))
    .map((o) => [o.offsetMm - sideClearanceMm, o.offsetMm + o.widthMm + sideClearanceMm] as Interval);
}

/**
 * Usable intervals along a wall for objects occupying `band`.
 * `extraBlocked` lets callers subtract existing cabinets / items.
 */
export function getUsableWallIntervals(input: {
  wall: WallDefinition;
  band: VerticalBand;
  sideClearanceMm?: number;
  extraBlocked?: readonly Interval[];
  minLengthMm?: number;
}): Interval[] {
  const length = getWallLengthMm(input.wall);
  const blocked = [
    ...openingBlockedIntervals(input.wall, input.band, input.sideClearanceMm ?? 0),
    ...(input.extraBlocked ?? []),
  ];
  return subtractIntervals(length, blocked, input.minLengthMm ?? 0);
}

/** Candidate start offsets for a span of `widthMm` within `free`,
 *  ordered by distance from `desired` (ties → smaller offset). */
export function candidateOffsets(free: readonly Interval[], widthMm: number, desired: number): number[] {
  const out: number[] = [];
  for (const [a, b] of free) {
    if (b - a < widthMm - 1e-6) continue;
    out.push(Math.min(Math.max(desired, a), b - widthMm));
  }
  return out.sort((p, q) => Math.abs(p - desired) - Math.abs(q - desired) || p - q);
}

export function roundInterval([a, b]: Interval): Interval {
  return [Math.round(a), Math.round(b)];
}
