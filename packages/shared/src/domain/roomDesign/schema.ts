import { z } from "zod";
import type { CabinetType } from "../../types/cabinet";

// RoomDesignPlan — the typed contract the AI Space Planner model returns.
//
// The model proposes INTENT only:
//   · which cabinets belong on which REAL wall id (never `wallSide`)
//   · which EXISTING Scene Asset definitions to place, and how they relate
//     to walls / each other
//
// It never owns final geometry. Every coordinate in here is a HINT that
// the deterministic planner (planner.ts) validates and, where safe,
// resolves. Nothing in this shape is persisted directly.
//
// Strict: unknown keys anywhere are a parse failure, so a malformed model
// response can never be partially persisted.

export const ROOM_DESIGN_PLAN_SCHEMA_VERSION = "1.0" as const;

/** Every CabinetType the existing cabinet pipeline supports. The planner
 *  never invents another one. */
export const ROOM_DESIGN_CABINET_TYPES = [
  "base",
  "wall",
  "tall",
  "corner",
  "drawer_base",
  "sink_base",
  "island",
] as const satisfies readonly CabinetType[];

export const ROOM_DESIGN_FINISHES = [
  "light_oak",
  "natural_wood",
  "dark_walnut",
  "white_painted",
  "modern_gloss",
  "glass",
  "metal",
] as const;
export type RoomDesignFinish = (typeof ROOM_DESIGN_FINISHES)[number];

export const ROOM_DESIGN_MAX_CABINETS = 40;
export const ROOM_DESIGN_MAX_SCENE_ASSETS = 40;

const CLIENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const clientId = z.string().regex(CLIENT_ID_RE, "clientId must be 1–64 chars of [A-Za-z0-9_-]");
const wallId = z.string().min(1).max(191);
const shortText = (max: number) => z.string().max(max);
const mm = z.number().finite();
const positiveMm = (max: number) => z.number().finite().positive().max(max);
const optionalGap = z.number().finite().min(0).max(5000).optional();

const pointXZ = z.object({ x: mm, z: mm }).strict();

// ─── Cabinets ──────────────────────────────────────────────────────────

/** Subset of Cabinet.parameters the model may author. Manufacturing keys
 *  (profiles, systems, interiorComponents, construction math) are NOT
 *  writable from room design — the existing cabinet pipeline owns them. */
export const plannedCabinetParametersSchema = z
  .object({
    role: z.enum(["cabinet", "opening", "led_strip", "open_shelf"]).optional(),
    columns: z.number().int().min(1).max(4).optional(),
    rows: z.number().int().min(1).max(5).optional(),
    doorCount: z.number().int().min(0).max(6).optional(),
    drawerCount: z.number().int().min(0).max(8).optional(),
    shelfCount: z.number().int().min(0).max(8).optional(),
    toeKickHeight: z.number().finite().min(0).max(200).optional(),
    finishStyle: z.enum(ROOM_DESIGN_FINISHES).optional(),
  })
  .strict();

export const cabinetWallAnchorSchema = z.enum(["start", "center", "end", "under_window"]);

export const plannedCabinetWallPlacementSchema = z
  .object({
    kind: z.literal("wall"),
    wallId,
    /** Wall-local X of the cabinet's LEFT edge. Optional — omitted means
     *  "chain after the previous cabinet on this wall" (or use `anchor`). */
    offsetMm: mm.optional(),
    anchor: cabinetWallAnchorSchema.optional(),
    /** Window to center under when anchor = "under_window". */
    openingId: z.string().min(1).max(191).optional(),
    /** Bottom of cabinet above floor. Floor-mounted types are always 0. */
    elevationMm: z.number().finite().min(0).max(4000).optional(),
  })
  .strict();

export const plannedCabinetFreeRelationshipSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("center_in_room") }).strict(),
  z.object({ kind: z.literal("in_front_of"), targetClientId: clientId, gapMm: optionalGap }).strict(),
]);

export const plannedCabinetFreePlacementSchema = z
  .object({
    kind: z.literal("free"),
    /** Footprint CENTER on the floor plan (mm). Free cabinets render
     *  axis-aligned (no rotation) — the current renderer contract. */
    positionMm: pointXZ.optional(),
    relationship: plannedCabinetFreeRelationshipSchema.optional(),
  })
  .strict()
  .refine((p) => p.positionMm !== undefined || p.relationship !== undefined, {
    message: "free cabinet placement needs positionMm or relationship",
  });

export const plannedCabinetSchema = z
  .object({
    clientId,
    name: z.string().min(1).max(120),
    type: z.enum(ROOM_DESIGN_CABINET_TYPES),
    width: positiveMm(6000),
    height: positiveMm(3600),
    depth: positiveMm(1500),
    parameters: plannedCabinetParametersSchema.default({}),
    placement: z.union([plannedCabinetWallPlacementSchema, plannedCabinetFreePlacementSchema]),
    rationale: shortText(300).optional(),
  })
  .strict();

// ─── Scene assets ──────────────────────────────────────────────────────

const targetRel = <K extends string>(kind: K) =>
  z.object({ kind: z.literal(kind), targetClientId: clientId, gapMm: optionalGap }).strict();

/** Small deterministic relationship vocabulary for floor assets. */
export const placementRelationshipSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("against_wall"),
      wallId,
      anchor: z.enum(["start", "center", "end"]).optional(),
      /** Wall-local X of the asset CENTER along the wall. */
      offsetMm: mm.optional(),
    })
    .strict(),
  z.object({ kind: z.literal("center_on_wall"), wallId }).strict(),
  z.object({ kind: z.literal("face_wall"), wallId, distanceMm: optionalGap }).strict(),
  z.object({ kind: z.literal("face_target"), targetClientId: clientId, distanceMm: optionalGap }).strict(),
  z.object({ kind: z.literal("center_in_room") }).strict(),
  targetRel("in_front_of"),
  targetRel("behind"),
  targetRel("left_of"),
  targetRel("right_of"),
  targetRel("near"),
  z.object({ kind: z.literal("under"), targetClientId: clientId }).strict(),
  z
    .object({ kind: z.literal("under_window"), wallId, openingId: z.string().min(1).max(191).optional() })
    .strict(),
]);
export type PlacementRelationship = z.infer<typeof placementRelationshipSchema>;
export type PlacementRelationshipKind = PlacementRelationship["kind"];

export const plannedAssetFloorPlacementSchema = z
  .object({
    kind: z.literal("floor"),
    relationship: placementRelationshipSchema.optional(),
    /** Bottom-center position hint (mm). */
    positionMm: pointXZ.optional(),
    rotationYDeg: z.number().finite().min(-360).max(360).optional(),
  })
  .strict()
  .refine((p) => p.positionMm !== undefined || p.relationship !== undefined, {
    message: "floor placement needs positionMm or relationship",
  });

export const plannedAssetWallPlacementSchema = z
  .object({
    kind: z.literal("wall"),
    wallId,
    /** Wall-local X of the asset CENTER along the wall. */
    offsetMm: mm.optional(),
    anchor: z.enum(["start", "center", "end"]).optional(),
    /** Center over this planned/existing item's position along the wall. */
    alignToClientId: clientId.optional(),
    /** Bottom of the asset above the floor. */
    elevationMm: z.number().finite().min(0).max(4000).optional(),
  })
  .strict();

export const plannedSceneAssetSchema = z
  .object({
    clientId,
    /** MUST be an id from the supplied asset catalog. */
    assetDefinitionId: z.string().min(1).max(191),
    placement: z.union([plannedAssetFloorPlacementSchema, plannedAssetWallPlacementSchema]),
    rationale: shortText(300).optional(),
  })
  .strict();

// ─── Unavailable assets / architecture ops ─────────────────────────────

export const unavailableAssetSchema = z
  .object({
    category: z.string().min(1).max(40),
    description: z.string().min(1).max(160),
    quantity: z.number().int().min(1).max(20).default(1),
  })
  .strict();

/** Typed architecture operations. V1 PARSES them (so a model that emits
 *  one does not invalidate the whole plan) but never applies them — the
 *  planner reports ARCHITECTURE_OPERATION_DEFERRED. Room.metadata.architecture
 *  is never written by room design. */
export const architectureOperationSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("add_opening"),
      wallId,
      openingType: z.enum(["door", "window", "opening"]),
      widthMm: positiveMm(6000),
      heightMm: positiveMm(4000),
      offsetMm: mm.optional(),
      sillHeightMm: z.number().finite().min(0).max(3000).optional(),
    })
    .strict(),
  z.object({ kind: z.literal("set_room_preset"), preset: z.string().min(1).max(40) }).strict(),
]);

// ─── Plan ──────────────────────────────────────────────────────────────

export const roomDesignPlanSchema = z
  .object({
    schemaVersion: z.literal(ROOM_DESIGN_PLAN_SCHEMA_VERSION),
    concept: z.string().min(1).max(600),
    roomType: z.string().min(1).max(60),
    style: z.string().max(120).default(""),
    primaryFinish: z.enum(ROOM_DESIGN_FINISHES).default("natural_wood"),
    requirements: z.array(shortText(200)).max(20).default([]),
    assumptions: z.array(shortText(200)).max(20).default([]),
    architectureOperations: z.array(architectureOperationSchema).max(10).default([]),
    cabinets: z.array(plannedCabinetSchema).max(ROOM_DESIGN_MAX_CABINETS).default([]),
    sceneAssets: z.array(plannedSceneAssetSchema).max(ROOM_DESIGN_MAX_SCENE_ASSETS).default([]),
    unavailableAssets: z.array(unavailableAssetSchema).max(20).default([]),
    designNotes: z.array(shortText(300)).max(20).default([]),
  })
  .strict()
  .superRefine((plan, ctx) => {
    const seen = new Set<string>();
    const all = [
      ...plan.cabinets.map((c, i) => ({ id: c.clientId, path: ["cabinets", i, "clientId"] })),
      ...plan.sceneAssets.map((a, i) => ({ id: a.clientId, path: ["sceneAssets", i, "clientId"] })),
    ];
    for (const { id, path } of all) {
      if (seen.has(id)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path, message: `duplicate clientId "${id}"` });
      }
      seen.add(id);
    }
  });

export type RoomDesignPlan = z.infer<typeof roomDesignPlanSchema>;
export type RoomDesignPlanInput = z.input<typeof roomDesignPlanSchema>;
export type PlannedCabinet = z.infer<typeof plannedCabinetSchema>;
export type PlannedCabinetWallPlacement = z.infer<typeof plannedCabinetWallPlacementSchema>;
export type PlannedCabinetFreePlacement = z.infer<typeof plannedCabinetFreePlacementSchema>;
export type PlannedSceneAsset = z.infer<typeof plannedSceneAssetSchema>;
export type PlannedAssetFloorPlacement = z.infer<typeof plannedAssetFloorPlacementSchema>;
export type PlannedAssetWallPlacement = z.infer<typeof plannedAssetWallPlacementSchema>;
export type UnavailableAsset = z.infer<typeof unavailableAssetSchema>;
export type ArchitectureOperation = z.infer<typeof architectureOperationSchema>;

export type RoomDesignPlanParseResult =
  | { ok: true; plan: RoomDesignPlan }
  | { ok: false; error: string; issues: string[] };

/** Strict structural parse. Never throws. `issues` is capped so a broken
 *  model response cannot produce an unbounded error body. */
export function parseRoomDesignPlan(raw: unknown): RoomDesignPlanParseResult {
  const parsed = roomDesignPlanSchema.safeParse(raw);
  if (parsed.success) return { ok: true, plan: parsed.data };
  const issues = parsed.error.issues
    .slice(0, 12)
    .map((i) => `${i.path.join(".") || "plan"}: ${i.message}`);
  return { ok: false, error: "Room design plan failed validation.", issues };
}
