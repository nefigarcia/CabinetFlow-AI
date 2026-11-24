import type { PrismaClient } from "@woodcraft/db";
import {
  DEFAULT_SCENE_ASSET_CATALOG,
  buildPlanningAssetCatalog,
  buildRoomPlanningContext,
  getRoomType,
  type Cabinet,
  type ExistingAssetDefinitionInfo,
  type PlanningAssetCatalog,
  type RoomPlanningContext,
} from "@woodcraft/shared";
import { serializeSceneAssetDefinition } from "./sceneAssetDefinitionSerializer";
import { serializeSceneAssetInstance } from "./sceneAssetSerializer";

// Server-side loader for the AI Space Planner.
//
// The server is authoritative for everything the planner reasons about:
// tenancy-checked room, its architecture, existing cabinets / scene
// assets, and the asset catalog. The browser never supplies a catalog.
//
// SceneAssetDefinitions are loaded in ONE query (no N+1): every
// definition visible to the org (SYSTEM + own ORGANIZATION) that is
// either placeable (active) / referenced, or used by an existing instance
// in this room (which may be archived — it still occupies space).

export interface RoomDesignInputs {
  room: { id: string; name: string; metadata: Record<string, unknown> | null };
  context: RoomPlanningContext;
  catalog: PlanningAssetCatalog;
}

export async function loadRoomDesignInputs(input: {
  prisma: PrismaClient;
  orgId: string;
  projectId: string;
  roomId: string;
  /** Generation: rank + cap the catalog for the model. */
  prompt?: string;
  /** Apply: only these definition ids are candidates; never trimmed. */
  referencedDefinitionIds?: readonly string[];
}): Promise<RoomDesignInputs | null> {
  const { prisma, orgId } = input;
  const room = await prisma.room.findFirst({
    where: { id: input.roomId, projectId: input.projectId, orgId },
  });
  if (!room) return null;

  const [cabinetRows, instanceRows] = await Promise.all([
    prisma.cabinet.findMany({
      where: { roomId: room.id, orgId },
      select: {
        id: true,
        name: true,
        type: true,
        width: true,
        height: true,
        depth: true,
        posX: true,
        posY: true,
        posZ: true,
        parameters: true,
      },
    }),
    prisma.sceneAssetInstance.findMany({ where: { roomId: room.id, orgId } }),
  ]);
  const instances = instanceRows.map(serializeSceneAssetInstance);
  const existingIds = [...new Set(instances.map((i) => i.assetDefinitionId))];

  const visible = { OR: [{ scope: "system" }, { scope: "org", orgId }] };
  const candidateFilter = input.referencedDefinitionIds
    ? { id: { in: [...new Set([...input.referencedDefinitionIds, ...existingIds])] } }
    : { OR: [{ active: true }, { id: { in: existingIds } }] };
  const definitionRows = await prisma.sceneAssetDefinition.findMany({
    where: { AND: [visible, candidateFilter] },
  });
  const records = definitionRows.map(serializeSceneAssetDefinition);

  const metadata =
    room.metadata && typeof room.metadata === "object" && !Array.isArray(room.metadata)
      ? (room.metadata as Record<string, unknown>)
      : null;

  // Existing instances: DB definitions first, legacy static catalog as
  // the same read-only fallback the renderer uses.
  const defInfo = new Map<string, ExistingAssetDefinitionInfo>();
  for (const d of DEFAULT_SCENE_ASSET_CATALOG) {
    defInfo.set(d.id, {
      id: d.id,
      name: d.name,
      category: d.category,
      ...d.dimensionsMm,
      flat: d.category === "rug" || d.collision?.enabled === false,
    });
  }
  for (const r of records) {
    defInfo.set(r.id, {
      id: r.id,
      name: r.name,
      category: r.category,
      widthMm: r.widthMm,
      heightMm: r.heightMm,
      depthMm: r.depthMm,
      flat: r.category === "rug" || r.collision?.enabled === false,
    });
  }

  const context = buildRoomPlanningContext({
    room: {
      id: room.id,
      name: room.name,
      metadata,
      width: Number(room.width),
      height: Number(room.height),
      depth: Number(room.depth),
    },
    cabinets: cabinetRows.map((c) => ({
      id: c.id,
      name: c.name,
      type: c.type as Cabinet["type"],
      width: Number(c.width),
      height: Number(c.height),
      depth: Number(c.depth),
      posX: Number(c.posX),
      posY: Number(c.posY),
      posZ: Number(c.posZ),
      parameters: (c.parameters ?? {}) as Cabinet["parameters"],
    })),
    sceneAssets: instances,
    assetDefinitions: existingIds.flatMap((id) => (defInfo.has(id) ? [defInfo.get(id)!] : [])),
  });

  const catalog = buildPlanningAssetCatalog({
    records,
    orgId,
    prompt: input.prompt,
    roomType: getRoomType({ metadata }),
    ...(input.referencedDefinitionIds
      ? { requiredIds: input.referencedDefinitionIds, maxEntries: Number.MAX_SAFE_INTEGER, maxPerKind: Number.MAX_SAFE_INTEGER }
      : {}),
  });

  return { room: { id: room.id, name: room.name, metadata }, context, catalog };
}

/** Structured, PII-free development log line. Never includes prompt text,
 *  asset ids, project ids, or tokens. */
export function logRoomDesign(event: string, data: Record<string, number | string | boolean>): void {
  if (process.env.NODE_ENV === "production" && event !== "apply_failed" && event !== "model_invalid") return;
  console.info(`[room-design] ${event}`, data);
}
