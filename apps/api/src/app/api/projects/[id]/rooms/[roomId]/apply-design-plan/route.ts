import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { getContext } from "@/lib/context";
import { apiError, ok } from "@/lib/errors";
import {
  canMutateDesignContent,
  FORBIDDEN_CODE,
  FORBIDDEN_MESSAGE_ASSIGN,
} from "@/lib/authz";
import { cadService } from "@/lib/services";
import { syncParts } from "@/lib/parts";
import { prismaCabinetParameterRefLookup } from "@/lib/cabinet-parameters";
import { placementToColumns, serializeSceneAssetInstance } from "@/lib/sceneAssetSerializer";
import { loadRoomDesignInputs, logRoomDesign } from "@/lib/room-design";
import { recordFirstCabinetMilestone } from "@/lib/account/milestones";
import type { Cabinet as PrismaCabinet, SceneAssetInstance as PrismaSceneAssetInstance } from "@woodcraft/db";
import {
  gateCabinetParametersWrite,
  parseRoomDesignPlan,
  persistRoomDesignWritePlan,
  prepareRoomDesignApply,
  type RoomDesignApplyDb,
} from "@woodcraft/shared";

// POST /api/projects/:id/rooms/:roomId/apply-design-plan
//
// Persists a reviewed AI room design. The browser sends ONLY the plan
// (intent). Everything else is re-derived on the server:
//
//   1. authenticate + role (owner/admin/designer; viewer → 403)
//   2. project/room tenancy
//   3. strict plan parse
//   4. ONE query for every referenced + in-room SceneAssetDefinition
//      (SYSTEM / own-org, active for new placement)
//   5. deterministic planner re-run against FRESH room data —
//      any planner error → 422, nothing written
//   6. canonical Cabinet.parameters write gate for every cabinet
//   7. ONE transaction: all Cabinet + SceneAssetInstance rows, or none
//   8. after commit: cad-service parts per cabinet (non-fatal, identical
//      to the existing Cabinet POST — parts self-heal on next load)
//
// Existing room content is never modified or deleted.

type Params = { params: { id: string; roomId: string } };

export async function POST(req: NextRequest, { params }: Params) {
  const { orgId, role, userId } = getContext(req);
  if (!orgId) return apiError("Unauthorized", 401);
  if (!canMutateDesignContent(role)) {
    return apiError(FORBIDDEN_MESSAGE_ASSIGN, 403, FORBIDDEN_CODE);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return apiError("Invalid JSON body", 400);
  }
  const parsed = parseRoomDesignPlan((body as { plan?: unknown } | null)?.plan);
  if (!parsed.ok) {
    return Response.json(
      { error: "Room design plan is invalid.", code: "VALIDATION_ERROR", issues: parsed.issues },
      { status: 422 },
    );
  }
  const plan = parsed.plan;

  const inputs = await loadRoomDesignInputs({
    prisma,
    orgId,
    projectId: params.id,
    roomId: params.roomId,
    referencedDefinitionIds: plan.sceneAssets.map((a) => a.assetDefinitionId),
  });
  if (!inputs) return apiError("Room not found", 404);

  const prepared = prepareRoomDesignApply({ plan, context: inputs.context, catalog: inputs.catalog.entries });
  if (!prepared.ok) {
    return Response.json(
      {
        error: "The design no longer fits this room. Review the issues and try again.",
        code: "PLAN_INVALID",
        issues: prepared.issues,
        summary: prepared.resolution.summary,
      },
      { status: 422 },
    );
  }
  const writePlan = prepared.writePlan;

  // Same parameter write gate as Cabinet POST / PATCH — before any write.
  for (const cab of writePlan.cabinets) {
    const gate = await gateCabinetParametersWrite({
      orgId,
      cabinetType: cab.type,
      parameters: cab.parameters,
      lookup: prismaCabinetParameterRefLookup,
    });
    if (!gate.ok) {
      return apiError(`"${cab.name}": ${gate.error}`, gate.status, gate.code);
    }
    cab.parameters = gate.parameters ?? {};
  }

  let created: { cabinets: PrismaCabinet[]; sceneAssets: PrismaSceneAssetInstance[] };
  try {
    // Prisma's interactive-transaction client satisfies the structural
    // RoomDesignApplyDb contract; the cast only bridges JSON-column typing.
    created = await persistRoomDesignWritePlan(
      prisma as unknown as RoomDesignApplyDb<PrismaCabinet, PrismaSceneAssetInstance>,
      { orgId, roomId: inputs.room.id, writePlan, placementToColumns },
    );
  } catch (err) {
    logRoomDesign("apply_failed", { cabinets: writePlan.cabinets.length, sceneAssets: writePlan.sceneAssets.length });
    console.error("[room-design] apply transaction failed:", err instanceof Error ? err.message : "unknown");
    return apiError("Applying the design failed. No changes were saved.", 500, "APPLY_FAILED");
  }

  // External service — outside the transaction, non-fatal per cabinet.
  let partsPending = 0;
  if (created.cabinets.length > 0) await recordFirstCabinetMilestone(orgId, userId);

  const cabinets = [];
  for (const cabinet of created.cabinets) {
    const geometry = await cadService
      .computeGeometry({
        cabinet_id: cabinet.id,
        type: cabinet.type,
        width: Number(cabinet.width),
        height: Number(cabinet.height),
        depth: Number(cabinet.depth),
        parameters: cabinet.parameters as Record<string, unknown>,
        material_thickness: 18,
      })
      .catch((err: unknown) => {
        console.error("[cad-service] geometry request failed:", err instanceof Error ? err.message : "unknown");
        return null;
      });
    const parts = geometry ? await syncParts(cabinet.id, orgId, geometry.parts).catch(() => []) : [];
    if (!geometry) partsPending++;
    cabinets.push({ ...cabinet, parts, _cadWarnings: geometry?.warnings ?? [] });
  }

  logRoomDesign("plan_applied", {
    cabinets: cabinets.length,
    sceneAssets: created.sceneAssets.length,
    partsPending,
    warnings: prepared.resolution.summary.warningCount,
  });

  return ok(
    {
      cabinets,
      sceneAssets: created.sceneAssets.map(serializeSceneAssetInstance),
      summary: prepared.resolution.summary,
      issues: prepared.resolution.issues,
      partsPending,
    },
    201,
  );
}
