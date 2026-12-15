import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { getContext } from "@/lib/context";
import { parseBody, createCabinetSchema } from "@/lib/validate";
import { cadService } from "@/lib/services";
import { syncParts } from "@/lib/parts";
import { apiError, ok } from "@/lib/errors";
import type { Prisma } from "@woodcraft/db";
import { gateCabinetParametersWrite } from "@woodcraft/shared";
import { prismaCabinetParameterRefLookup } from "@/lib/cabinet-parameters";
import { recordFirstCabinetMilestone } from "@/lib/account/milestones";
import {
  canAssignCabinetSystems,
  FORBIDDEN_CODE,
  FORBIDDEN_MESSAGE_ASSIGN,
} from "@/lib/authz";

type CabinetWithParts = Prisma.CabinetGetPayload<{
  include: { parts: true; material: true };
}>;

type Params = { params: { id: string; roomId: string } };

async function assertRoom(roomId: string, projectId: string, orgId: string) {
  return prisma.room.findFirst({ where: { id: roomId, projectId, orgId } });
}

export async function GET(req: NextRequest, { params }: Params) {
  const { orgId } = getContext(req);

  if (!await assertRoom(params.roomId, params.id, orgId)) {
    return apiError("Room not found", 404);
  }

  const cabinets = await prisma.cabinet.findMany({
    where: { roomId: params.roomId, orgId },
    include: { parts: { orderBy: { partType: "asc" } }, material: true },
    orderBy: { createdAt: "asc" },
  });

  // Auto-heal cabinets whose parts were never persisted (e.g. CAD service was
  // unavailable when the cabinet was created). Runs once per affected cabinet.
  const healed = await Promise.all(
    cabinets.map(async (cabinet: CabinetWithParts) => {
      if (cabinet.parts.length > 0) return cabinet;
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
        .catch(() => null);
      if (!geometry) return cabinet;
      const parts = await syncParts(cabinet.id, orgId, geometry.parts);
      return { ...cabinet, parts };
    })
  );

  return ok(healed);
}

export async function POST(req: NextRequest, { params }: Params) {
  const { orgId, role, userId } = getContext(req);
  if (!orgId) return apiError("Unauthorized", 401);
  // Same cabinet-mutation role semantics as Cabinet PATCH:
  // owner/admin/designer allowed, viewer forbidden.
  if (!canAssignCabinetSystems(role)) {
    return apiError(FORBIDDEN_MESSAGE_ASSIGN, 403, FORBIDDEN_CODE);
  }

  if (!await assertRoom(params.roomId, params.id, orgId)) {
    return apiError("Room not found", 404);
  }

  let body: unknown;
  try { body = await req.json(); } catch { return apiError("Invalid JSON body", 400); }

  const parsed = parseBody(createCabinetSchema, body);
  if (!parsed.success) return apiError(parsed.error, 422, "VALIDATION_ERROR");

  // Verify materialId ownership if provided
  if (parsed.data.materialId) {
    const mat = await prisma.material.findFirst({ where: { id: parsed.data.materialId, orgId } });
    if (!mat) return apiError("Material not found", 404);
  }

  // ── Canonical Cabinet.parameters write gate (shared with PATCH) ───────────
  // createCabinetSchema's `parameters` is `z.record(z.any())`. No stored
  // parameters exist on create, so the Phase 3.1a policy rejects ANY
  // definitionId (fail-closed).
  const gate = await gateCabinetParametersWrite({
    orgId,
    cabinetType: parsed.data.type,
    parameters: parsed.data.parameters,
    lookup: prismaCabinetParameterRefLookup,
  });
  if (!gate.ok) return apiError(gate.error, gate.status, gate.code);

  // Create the cabinet record first
  const cabinet = await prisma.cabinet.create({
    data: {
      ...parsed.data,
      parameters: gate.parameters ?? {},
      roomId: params.roomId,
      orgId,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any,
  });
  // Org activation milestone (first persisted cabinet) — never throws.
  await recordFirstCabinetMilestone(orgId, userId);

  // Call cad-service to compute initial parts (non-fatal if unavailable)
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
      console.error("[cad-service] geometry request failed:", err);
      return null;
    });

  const parts = geometry
    ? await syncParts(cabinet.id, orgId, geometry.parts)
    : [];

  return ok({ ...cabinet, parts, _cadWarnings: geometry?.warnings ?? [] }, 201);
}
