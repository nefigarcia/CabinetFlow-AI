import type { CabinetType } from "../../types/cabinet";
import {
  withInstanceDefaults,
  type NormalizedInstanceCreate,
} from "../sceneAssets/scene-asset-instance";
import type { SceneAssetInstancePlacement } from "../sceneAssets/instance-placement";
import type { PlanningAssetEntry } from "./asset-catalog";
import type { RoomPlanningContext } from "./context";
import type { PlannerIssue } from "./issues";
import { resolveRoomDesignPlan, type RoomDesignResolution } from "./planner";
import type { RoomDesignPlan } from "./schema";

// Apply Design — server-side orchestration helpers.
//
// 1. prepareRoomDesignApply: re-resolves the COMPLETE plan against fresh
//    room data + the server-loaded catalog. Any planner error → nothing is
//    written. Pure; no I/O.
// 2. persistRoomDesignWritePlan: creates every Cabinet + SceneAssetInstance
//    row inside ONE database transaction. A failure on row N rolls back
//    rows 1..N-1 — no half-applied room.
//
// External services (cad-service part generation) are NOT part of the
// transaction; the route runs them after commit, non-fatally, exactly like
// the existing Cabinet POST (parts self-heal on the next room load).

export interface CabinetWriteRow {
  clientId: string;
  type: CabinetType;
  name: string;
  width: number;
  height: number;
  depth: number;
  posX: number;
  posY: number;
  posZ: number;
  parameters: Record<string, unknown>;
}

export interface SceneAssetWriteRow {
  clientId: string;
  create: NormalizedInstanceCreate;
}

export interface RoomDesignWritePlan {
  cabinets: CabinetWriteRow[];
  sceneAssets: SceneAssetWriteRow[];
}

export type PrepareRoomDesignApplyResult =
  | { ok: true; resolution: RoomDesignResolution; writePlan: RoomDesignWritePlan }
  | { ok: false; resolution: RoomDesignResolution; issues: PlannerIssue[] };

export function buildRoomDesignWritePlan(resolution: RoomDesignResolution): RoomDesignWritePlan {
  return {
    cabinets: resolution.cabinets.map((c) => ({
      clientId: c.clientId,
      type: c.type,
      name: c.name,
      width: c.width,
      height: c.height,
      depth: c.depth,
      posX: c.posX,
      posY: c.posY,
      posZ: c.posZ,
      parameters: c.parameters,
    })),
    sceneAssets: resolution.sceneAssets.map((a) => ({ clientId: a.clientId, create: withInstanceDefaults(a.create) })),
  };
}

export function prepareRoomDesignApply(input: {
  plan: RoomDesignPlan;
  context: RoomPlanningContext;
  catalog: readonly PlanningAssetEntry[];
}): PrepareRoomDesignApplyResult {
  const resolution = resolveRoomDesignPlan(input);
  const blocking = resolution.issues.filter((i) => i.severity === "error");
  if (blocking.length > 0 || !resolution.summary.canApply) {
    return { ok: false, resolution, issues: blocking.length > 0 ? blocking : resolution.issues };
  }
  return { ok: true, resolution, writePlan: buildRoomDesignWritePlan(resolution) };
}

// ─── Persistence (structural Prisma subset; injected for tests) ────────

export interface SceneAssetPlacementColumns {
  placementMode: string;
  wallId: string | null;
  wallLocalX: number | null;
  wallLocalY: number | null;
  wallLocalZ: number | null;
}

export interface RoomDesignApplyTx<C, S> {
  cabinet: {
    create(args: {
      data: {
        orgId: string;
        roomId: string;
        type: CabinetType;
        name: string;
        width: number;
        height: number;
        depth: number;
        posX: number;
        posY: number;
        posZ: number;
        parameters: Record<string, unknown>;
      };
    }): PromiseLike<C>;
  };
  sceneAssetInstance: {
    create(args: {
      data: {
        orgId: string;
        roomId: string;
        assetDefinitionId: string;
        posX: number;
        posY: number;
        posZ: number;
        rotX: number;
        rotY: number;
        rotZ: number;
        visible: boolean;
      } & SceneAssetPlacementColumns;
    }): PromiseLike<S>;
  };
}

export interface RoomDesignApplyDb<C, S> {
  $transaction<R>(fn: (tx: RoomDesignApplyTx<C, S>) => Promise<R>): Promise<R>;
}

/** Creates every row of the write plan in ONE transaction. Rows are
 *  created sequentially in plan order so ids and failures are
 *  deterministic. Throws (after rollback) on any failure. */
export async function persistRoomDesignWritePlan<C, S>(
  db: RoomDesignApplyDb<C, S>,
  input: {
    orgId: string;
    roomId: string;
    writePlan: RoomDesignWritePlan;
    placementToColumns: (placement: SceneAssetInstancePlacement) => SceneAssetPlacementColumns;
  },
): Promise<{ cabinets: C[]; sceneAssets: S[] }> {
  const { orgId, roomId, writePlan } = input;
  return db.$transaction(async (tx) => {
    const cabinets: C[] = [];
    for (const c of writePlan.cabinets) {
      cabinets.push(
        await tx.cabinet.create({
          data: {
            orgId,
            roomId,
            type: c.type,
            name: c.name,
            width: c.width,
            height: c.height,
            depth: c.depth,
            posX: c.posX,
            posY: c.posY,
            posZ: c.posZ,
            parameters: c.parameters,
          },
        }),
      );
    }
    const sceneAssets: S[] = [];
    for (const a of writePlan.sceneAssets) {
      const i = a.create;
      sceneAssets.push(
        await tx.sceneAssetInstance.create({
          data: {
            orgId,
            roomId,
            assetDefinitionId: i.assetDefinitionId,
            posX: i.positionMm.x,
            posY: i.positionMm.y,
            posZ: i.positionMm.z,
            rotX: i.rotationDeg.x,
            rotY: i.rotationDeg.y,
            rotZ: i.rotationDeg.z,
            visible: i.visible,
            ...input.placementToColumns(i.placement),
          },
        }),
      );
    }
    return { cabinets, sceneAssets };
  });
}
