// Planning clearances for the AI Space Planner.
//
// These are SEMANTIC placement constraints the deterministic planner uses
// to keep a generated room usable. They are "planning clearances" — NOT a
// building-code check. Nothing in this module claims code compliance.
//
// All values are millimeters. Conservative residential defaults; callers
// may override any subset via `resolvePlanningClearances`.

export interface PlanningClearances {
  /** Depth of the circulation zone kept clear in front of every door
   *  (at least the door width, so the leaf can swing). */
  doorCirculationMm: number;
  /** Side gap kept between a wall cabinet / wall asset and an opening edge. */
  openingSideClearanceMm: number;
  /** Clear floor kept in front of base / tall cabinets (working aisle). */
  cabinetFrontClearanceMm: number;
  /** Walkway kept around free-standing cabinets (islands). */
  walkwayMm: number;
  /** Default distance between seating and the wall / target it faces. */
  viewingDistanceMm: number;
  /** Default gap for `in_front_of` (e.g. sofa → coffee table). */
  inFrontGapMm: number;
  /** Default gap for `left_of` / `right_of` / `near` / `behind`. */
  besideGapMm: number;
  /** Gap between a floor asset's back and the wall it stands against. */
  wallGapMm: number;
  /** Default bottom elevation for wall-hung scene assets. */
  wallAssetElevationMm: number;
  /** Bounded candidate search: max radius and step for floor placement. */
  searchRadiusMm: number;
  searchStepMm: number;
  /** Geometric tolerance — touching faces are never a collision. */
  epsilonMm: number;
}

export const DEFAULT_PLANNING_CLEARANCES: PlanningClearances = {
  doorCirculationMm: 900,
  openingSideClearanceMm: 50,
  cabinetFrontClearanceMm: 900,
  walkwayMm: 900,
  viewingDistanceMm: 2400,
  inFrontGapMm: 450,
  besideGapMm: 100,
  wallGapMm: 20,
  wallAssetElevationMm: 1200,
  searchRadiusMm: 2000,
  searchStepMm: 100,
  epsilonMm: 1,
};

export function resolvePlanningClearances(
  overrides?: Partial<PlanningClearances>,
): PlanningClearances {
  return { ...DEFAULT_PLANNING_CLEARANCES, ...(overrides ?? {}) };
}

/** Wall-local vertical bands used to report usable wall intervals to the
 *  model. Bottom/top in mm above the floor. */
export const PLANNING_BANDS = {
  /** Base / drawer / sink cabinets (counter height incl. top). */
  base: { yMin: 0, yMax: 900 },
  /** Upper wall cabinets. */
  upper: { yMin: 1400, yMax: 2150 },
  /** Full-height tall cabinets. */
  tall: { yMin: 0, yMax: 2140 },
} as const;

export type PlanningBand = keyof typeof PLANNING_BANDS;
