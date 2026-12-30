import { z } from "zod";

// AI Design Benchmark Lab — scenario + layout formats. Units: millimetres.
// Plan coordinates are (x, z) on the floor; y is height. A room is a simple
// polygon; wall i runs from vertex i to vertex i+1.

export const CABINET_TYPES = ["base", "wall", "tall", "corner", "drawer_base", "sink_base", "island", "vanity"] as const;
export type CabinetType = (typeof CABINET_TYPES)[number];

const point = z.tuple([z.number(), z.number()]);

export const openingSchema = z.object({
  wall: z.number().int().min(0),
  kind: z.enum(["door", "window", "opening"]),
  offset: z.number().min(0), // from the wall's start vertex
  width: z.number().positive(),
  sill: z.number().min(0).default(0),
  height: z.number().positive(),
});

export const requirementSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("include_type"), type: z.enum(CABINET_TYPES), min: z.number().int().min(1) }),
  z.object({ kind: z.literal("include_asset"), assetId: z.string(), min: z.number().int().min(1) }),
  z.object({ kind: z.literal("max_cabinets"), max: z.number().int().min(0) }),
  z.object({ kind: z.literal("use_walls"), walls: z.array(z.number().int().min(0)).min(1) }),
  z.object({ kind: z.literal("avoid_wall"), wall: z.number().int().min(0) }),
  z.object({ kind: z.literal("preserve_existing"), ids: z.array(z.string()).min(1) }),
]);
export type Requirement = z.infer<typeof requirementSchema>;

export const placedCabinetSchema = z.object({
  id: z.string(),
  type: z.enum(CABINET_TYPES),
  /** Footprint centre. */
  x: z.number(),
  z: z.number(),
  width: z.number().positive(),
  depth: z.number().positive(),
  height: z.number().positive(),
  /** Bottom of the box above the floor (wall cabinets ≈ 1370). */
  elevation: z.number().min(0).default(0),
  rotationDeg: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).default(0),
});
export type PlacedCabinet = z.infer<typeof placedCabinetSchema>;

export const placedAssetSchema = z.object({
  id: z.string(),
  assetId: z.string(),
  x: z.number(),
  z: z.number(),
  width: z.number().positive(),
  depth: z.number().positive(),
  height: z.number().positive(),
  rotationDeg: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).default(0),
});
export type PlacedAsset = z.infer<typeof placedAssetSchema>;

export const layoutSchema = z.object({
  /** "designed" = produced a layout; "refused" / "clarify" = declined or asked. */
  outcome: z.enum(["designed", "refused", "clarify"]),
  message: z.string().default(""),
  cabinets: z.array(placedCabinetSchema).default([]),
  assets: z.array(placedAssetSchema).default([]),
});
export type DesignLayout = z.infer<typeof layoutSchema>;

export const scenarioSchema = z.object({
  id: z.string().regex(/^DS-\d{3}$/),
  version: z.number().int().positive(),
  title: z.string(),
  /** Holdout scenarios are never shown to agents or used for tuning. */
  holdout: z.boolean().default(false),
  room: z.object({
    polygon: z.array(point).min(3),
    ceiling: z.number().positive(),
    openings: z.array(openingSchema).default([]),
  }),
  cabinetCatalog: z.array(z.enum(CABINET_TYPES)).min(1),
  assetCatalog: z.array(z.string()).default([]),
  existing: layoutSchema.shape.cabinets.default([]),
  request: z.string(),
  requirements: z.array(requirementSchema).default([]),
  preferences: z.array(z.string()).default([]),
  expectedOutcome: z.enum(["designed", "refused", "clarify"]),
  minCabinets: z.number().int().min(0).default(0),
  /** Capabilities the product must have for this scenario to be meaningful. */
  requiresCapabilities: z.array(z.string()).default([]),
});
export type DesignScenario = z.infer<typeof scenarioSchema>;

export const DEFAULT_WEIGHTS = {
  geometry: 0.25,
  instruction: 0.2,
  functional: 0.2,
  completeness: 0.15,
  visual: 0.1,
  persistence: 0.1,
} as const;
export type Category = keyof typeof DEFAULT_WEIGHTS;

/** How a result was produced. Fixture/replay results are NEVER reported as
 *  live model performance. */
export type EvaluationMode = "fixture" | "replay" | "live";
