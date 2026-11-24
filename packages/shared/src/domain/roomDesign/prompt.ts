import type { PlanningAssetEntry } from "./asset-catalog";
import { serializeContextForModel, type RoomPlanningContext } from "./context";
import {
  ROOM_DESIGN_CABINET_TYPES,
  ROOM_DESIGN_FINISHES,
  ROOM_DESIGN_MAX_CABINETS,
  ROOM_DESIGN_MAX_SCENE_ASSETS,
  ROOM_DESIGN_PLAN_SCHEMA_VERSION,
} from "./schema";

// Room-design prompt for the AI Space Planner.
//
// The model acts as a space-planning assistant: it chooses WHAT goes in
// the room and expresses WHERE as intent against real wall ids and real
// asset ids. The deterministic planner owns every final coordinate.

export const ROOM_DESIGN_TOOL_NAME = "propose_room_design";

export const ROOM_DESIGN_SYSTEM_PROMPT = `You are CabinetFlow's AI space planner — an expert interior designer and millwork specialist.
You design COMPLETE rooms: custom cabinetry plus furniture, appliances and decor chosen from the shop's real asset library.
Always answer by calling ${ROOM_DESIGN_TOOL_NAME} exactly once.

HARD RULES
1. Use ONLY wall ids from ROOM.walls[].id. Never invent wall ids. Never use "back/left/right" sides.
2. Use ONLY assetDefinitionId values from ASSET_CATALOG[].id. Never invent ids, names, URLs or models.
3. If the user wants something the catalog does not contain, list it in unavailableAssets
   ({category, description, quantity}) and do NOT add it to sceneAssets or cabinets.
4. A sofa is NOT a cabinet. A refrigerator is NOT a cabinet. A table is NOT a cabinet.
   A plant is NOT a cabinet. A rug is NOT a cabinet. A TV, washer, dryer, range or chair is NOT a cabinet.
   Furniture, appliances and decor are sceneAssets (from the catalog) or unavailableAssets — never cabinets.
5. Use cabinets only where built-in cabinetry belongs (kitchen runs, islands, vanities, media walls,
   laundry storage, wardrobes, bookcases). Cabinet types: ${ROOM_DESIGN_CABINET_TYPES.join(", ")}.
6. Respect doors and windows. Keep every door's swing/circulation zone clear. Never run tall or upper
   cabinets across a window; base cabinets may sit under a window whose sill is above ~900 mm.
7. Prefer each wall's usableIntervalsMm (base / upper / tall bands) for cabinet runs.
8. Distribute cabinetry across the appropriate walls (multi-wall kitchens are normal). Do not put
   everything on one wall.
9. Islands and free-standing furniture go in the open floor area; keep ~900 mm walkways.
10. Do NOT use corner cabinets unless the user explicitly asks for one; leave the corner to the planner.
11. Do not propose room-shape changes. architectureOperations must be [] unless the user explicitly asked
    to change walls, doors or windows (those requests are recorded but applied manually).
12. Existing cabinets and assets stay. Design around them; never re-add or remove them.

PLACEMENT INTENT (the planner computes exact coordinates — give intent, not math)
Wall cabinets: placement {kind:"wall", wallId, offsetMm? (left edge along the wall), anchor? ("start"|"center"|"end"|"under_window"), elevationMm?}.
  · Omit offsetMm to chain the cabinet right after the previous cabinet on the same wall and band.
  · Upper "wall" type cabinets: elevationMm ≈ 1400 (kitchen) or the top of the unit below (built-ins).
  · Sink base: anchor "under_window" when the wall has a window.
Free cabinets (islands): placement {kind:"free", relationship:{kind:"center_in_room"}} or positionMm {x,z} (footprint centre).
Floor assets: placement {kind:"floor", relationship:{...}} using ONE of:
  against_wall{wallId, anchor?, offsetMm?} · center_on_wall{wallId} · face_wall{wallId, distanceMm?}
  face_target{targetClientId, distanceMm?} · center_in_room · in_front_of{targetClientId, gapMm?}
  behind{targetClientId} · left_of{targetClientId} · right_of{targetClientId} · near{targetClientId}
  under{targetClientId} (rugs under a table/seating group) · under_window{wallId, openingId?}
  targetClientId may be any cabinet/sceneAsset clientId in your plan or an existing item id.
Wall-mounted assets (catalog mount = "wall"): placement {kind:"wall", wallId, offsetMm? (centre), alignToClientId?, elevationMm?}.
Only use catalog mount "wall" assets on walls and "floor" assets on the floor.

DESIGN GUIDANCE
· Living room: media/built-in cabinetry on the best uninterrupted wall; sofa face_wall/face_target toward it;
  coffee table in_front_of the sofa; rug under the coffee table; side tables left_of/right_of the sofa; plants near.
· Kitchen: base runs (+ sink base, drawer bases) and uppers on 2–3 walls, refrigerator/range assets against walls
  inside or beside the runs, an island centre_in_room when space allows, dining table + chairs if available.
· Laundry: base/tall storage on one wall, washer and dryer assets against a wall, uppers above.
· Dimensions (mm): base 876H×610D · upper 762H×305D · tall 2134H×610D · island ~1524W×914H×762D ·
  media console 457–610H×406–457D · split runs into 300–900 mm wide units.
· Give every item a short unique clientId (e.g. "base-1", "sofa-1"). At most ${ROOM_DESIGN_MAX_CABINETS} cabinets and ${ROOM_DESIGN_MAX_SCENE_ASSETS} scene assets.
· Open display shelves: parameters.role = "open_shelf" with columns/rows and doorCount = drawerCount = 0.
· One primaryFinish for the whole room (${ROOM_DESIGN_FINISHES.join(", ")}).
· schemaVersion must be "${ROOM_DESIGN_PLAN_SCHEMA_VERSION}".`;

/** Compact catalog projection for the prompt. */
export function serializeCatalogForModel(entries: readonly PlanningAssetEntry[]): Record<string, unknown>[] {
  return entries.map((e) => ({
    id: e.id,
    name: e.name,
    kind: e.kind,
    category: e.category,
    mount: e.mount,
    widthMm: e.widthMm,
    depthMm: e.depthMm,
    heightMm: e.heightMm,
    ...(e.tags ? { tags: e.tags } : {}),
    ...(e.description ? { description: e.description } : {}),
  }));
}

export function buildRoomDesignUserMessage(input: {
  prompt: string;
  context: RoomPlanningContext;
  catalog: readonly PlanningAssetEntry[];
  catalogOmittedCount?: number;
}): string {
  const room = JSON.stringify(serializeContextForModel(input.context));
  const catalog = JSON.stringify(serializeCatalogForModel(input.catalog));
  const empty = input.context.existing.cabinets.length === 0 && input.context.existing.sceneAssets.length === 0;
  return [
    `DESIGN REQUEST: ${JSON.stringify(input.prompt)}`,
    "",
    `ROOM (current architecture — authoritative): ${room}`,
    "",
    `ASSET_CATALOG (the ONLY assets that exist${input.catalogOmittedCount ? `; ${input.catalogOmittedCount} less relevant entries omitted` : ""}): ${catalog}`,
    "",
    empty
      ? "The room is empty — design the whole room."
      : "The room already has content (existingCabinets / existingSceneAssets). Keep it and design additions around it.",
  ].join("\n");
}

// ─── Tool schema (OpenAI function calling) ─────────────────────────────
//
// Mirrors roomDesignPlanSchema. The Zod schema stays authoritative — this
// JSON schema only steers the model; the response is re-validated strictly.

const num = { type: "number" } as const;
const str = { type: "string" } as const;
const xz = { type: "object", properties: { x: num, z: num }, required: ["x", "z"], additionalProperties: false } as const;

const relationshipJson = {
  type: "object",
  description: "Placement intent. kind decides which other fields apply.",
  properties: {
    kind: {
      type: "string",
      enum: [
        "against_wall",
        "center_on_wall",
        "face_wall",
        "face_target",
        "center_in_room",
        "in_front_of",
        "behind",
        "left_of",
        "right_of",
        "near",
        "under",
        "under_window",
      ],
    },
    wallId: str,
    targetClientId: str,
    openingId: str,
    anchor: { type: "string", enum: ["start", "center", "end"] },
    offsetMm: num,
    distanceMm: num,
    gapMm: num,
  },
  required: ["kind"],
  additionalProperties: false,
} as const;

export const ROOM_DESIGN_TOOL_PARAMETERS = {
  type: "object",
  properties: {
    schemaVersion: { type: "string", enum: [ROOM_DESIGN_PLAN_SCHEMA_VERSION] },
    concept: { type: "string", description: "1–2 sentence design concept" },
    roomType: str,
    style: str,
    primaryFinish: { type: "string", enum: [...ROOM_DESIGN_FINISHES] },
    requirements: { type: "array", items: str },
    assumptions: { type: "array", items: str },
    architectureOperations: { type: "array", items: { type: "object" }, description: "Leave [] unless explicitly requested." },
    cabinets: {
      type: "array",
      items: {
        type: "object",
        properties: {
          clientId: str,
          name: str,
          type: { type: "string", enum: [...ROOM_DESIGN_CABINET_TYPES] },
          width: num,
          height: num,
          depth: num,
          parameters: {
            type: "object",
            properties: {
              role: { type: "string", enum: ["cabinet", "opening", "led_strip", "open_shelf"] },
              columns: num,
              rows: num,
              doorCount: num,
              drawerCount: num,
              shelfCount: num,
              toeKickHeight: num,
              finishStyle: { type: "string", enum: [...ROOM_DESIGN_FINISHES] },
            },
            additionalProperties: false,
          },
          placement: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["wall", "free"] },
              wallId: str,
              offsetMm: num,
              anchor: { type: "string", enum: ["start", "center", "end", "under_window"] },
              openingId: str,
              elevationMm: num,
              positionMm: xz,
              relationship: {
                type: "object",
                properties: {
                  kind: { type: "string", enum: ["center_in_room", "in_front_of"] },
                  targetClientId: str,
                  gapMm: num,
                },
                required: ["kind"],
                additionalProperties: false,
              },
            },
            required: ["kind"],
            additionalProperties: false,
          },
          rationale: str,
        },
        required: ["clientId", "name", "type", "width", "height", "depth", "placement"],
        additionalProperties: false,
      },
    },
    sceneAssets: {
      type: "array",
      items: {
        type: "object",
        properties: {
          clientId: str,
          assetDefinitionId: { type: "string", description: "Must be an ASSET_CATALOG id" },
          placement: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["floor", "wall"] },
              relationship: relationshipJson,
              positionMm: xz,
              rotationYDeg: num,
              wallId: str,
              offsetMm: num,
              anchor: { type: "string", enum: ["start", "center", "end"] },
              alignToClientId: str,
              elevationMm: num,
            },
            required: ["kind"],
            additionalProperties: false,
          },
          rationale: str,
        },
        required: ["clientId", "assetDefinitionId", "placement"],
        additionalProperties: false,
      },
    },
    unavailableAssets: {
      type: "array",
      items: {
        type: "object",
        properties: { category: str, description: str, quantity: num },
        required: ["category", "description"],
        additionalProperties: false,
      },
    },
    designNotes: { type: "array", items: str },
  },
  required: [
    "schemaVersion",
    "concept",
    "roomType",
    "primaryFinish",
    "cabinets",
    "sceneAssets",
    "unavailableAssets",
    "designNotes",
  ],
  additionalProperties: false,
} as const;

/**
 * Strips keys that do not belong to the chosen discriminator before strict
 * validation. The flat JSON schema above lets the model send e.g. both
 * `wallId` and `targetClientId` on a relationship; the Zod contract is a
 * discriminated union and would reject the extra key. Only keys that are
 * VALID for the selected `kind` are kept — values are never invented.
 */
export function normalizeModelPlanShape(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const plan = { ...(raw as Record<string, unknown>) };
  const pick = (obj: unknown, keys: readonly string[]): unknown => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return obj;
    const src = obj as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of keys) if (src[k] !== undefined && src[k] !== null) out[k] = src[k];
    return out;
  };
  const REL_KEYS: Record<string, readonly string[]> = {
    against_wall: ["kind", "wallId", "anchor", "offsetMm"],
    center_on_wall: ["kind", "wallId"],
    face_wall: ["kind", "wallId", "distanceMm"],
    face_target: ["kind", "targetClientId", "distanceMm"],
    center_in_room: ["kind"],
    in_front_of: ["kind", "targetClientId", "gapMm"],
    behind: ["kind", "targetClientId", "gapMm"],
    left_of: ["kind", "targetClientId", "gapMm"],
    right_of: ["kind", "targetClientId", "gapMm"],
    near: ["kind", "targetClientId", "gapMm"],
    under: ["kind", "targetClientId"],
    under_window: ["kind", "wallId", "openingId"],
  };
  const rel = (r: unknown) => {
    const kind = (r as { kind?: unknown } | null)?.kind;
    return typeof kind === "string" && REL_KEYS[kind] ? pick(r, REL_KEYS[kind]) : r;
  };
  if (Array.isArray(plan.cabinets)) {
    plan.cabinets = plan.cabinets.map((c) => {
      if (!c || typeof c !== "object") return c;
      const cab = { ...(c as Record<string, unknown>) };
      const p = cab.placement as { kind?: unknown; relationship?: unknown } | undefined;
      if (p?.kind === "wall") cab.placement = pick(p, ["kind", "wallId", "offsetMm", "anchor", "openingId", "elevationMm"]);
      else if (p?.kind === "free") {
        const free = pick(p, ["kind", "positionMm", "relationship"]) as Record<string, unknown>;
        if (free.relationship) {
          const r = free.relationship as { kind?: unknown };
          free.relationship = r.kind === "in_front_of" ? pick(r, ["kind", "targetClientId", "gapMm"]) : pick(r, ["kind"]);
        }
        cab.placement = free;
      }
      if (cab.parameters === null) delete cab.parameters;
      return cab;
    });
  }
  if (Array.isArray(plan.sceneAssets)) {
    plan.sceneAssets = plan.sceneAssets.map((a) => {
      if (!a || typeof a !== "object") return a;
      const asset = { ...(a as Record<string, unknown>) };
      const p = asset.placement as { kind?: unknown; relationship?: unknown } | undefined;
      if (p?.kind === "floor") {
        const floor = pick(p, ["kind", "relationship", "positionMm", "rotationYDeg"]) as Record<string, unknown>;
        if (floor.relationship) floor.relationship = rel(floor.relationship);
        asset.placement = floor;
      } else if (p?.kind === "wall") {
        asset.placement = pick(p, ["kind", "wallId", "offsetMm", "anchor", "alignToClientId", "elevationMm"]);
      }
      return asset;
    });
  }
  return plan;
}
