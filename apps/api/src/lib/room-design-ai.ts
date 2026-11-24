import type OpenAI from "openai";
import type { PrismaClient } from "@woodcraft/db";
import {
  ROOM_DESIGN_SYSTEM_PROMPT,
  ROOM_DESIGN_TOOL_NAME,
  ROOM_DESIGN_TOOL_PARAMETERS,
  buildRoomDesignUserMessage,
  normalizeModelPlanShape,
  parseRoomDesignPlan,
  resolveRoomDesignPlan,
} from "@woodcraft/shared";
import { apiError, ok } from "./errors";
import { loadRoomDesignInputs, logRoomDesign } from "./room-design";

// AI Copilot — ROOM DESIGN mode.
//
//   server-loaded room + architecture + existing content + asset catalog
//        → ONE model call (semantic intent only)
//        → strict Zod RoomDesignPlan
//        → deterministic planner (referential + geometric validation)
//        → preview payload
//
// Nothing is persisted here. The client shows the preview and calls
// POST /projects/:id/rooms/:roomId/apply-design-plan, which re-validates
// the complete plan against fresh data before writing anything.
// No retries "until coordinates work": unresolved placements are issues.

export const ROOM_DESIGN_MAX_PROMPT_CHARS = 2000;

export async function generateRoomDesign(input: {
  prisma: PrismaClient;
  client: OpenAI;
  orgId: string;
  projectId: string;
  roomId: string;
  prompt: string;
}): Promise<Response> {
  const prompt = input.prompt.trim().slice(0, ROOM_DESIGN_MAX_PROMPT_CHARS);
  const inputs = await loadRoomDesignInputs({
    prisma: input.prisma,
    orgId: input.orgId,
    projectId: input.projectId,
    roomId: input.roomId,
    prompt,
  });
  if (!inputs) return apiError("Room not found", 404);
  const { context, catalog } = inputs;

  let raw: unknown;
  try {
    const response = await input.client.chat.completions.create({
      model: "gpt-4o",
      temperature: 0.4,
      messages: [
        { role: "system", content: ROOM_DESIGN_SYSTEM_PROMPT },
        {
          role: "user",
          content: buildRoomDesignUserMessage({
            prompt,
            context,
            catalog: catalog.entries,
            catalogOmittedCount: catalog.omittedCount,
          }),
        },
      ],
      tools: [
        {
          type: "function",
          function: {
            name: ROOM_DESIGN_TOOL_NAME,
            description: "Propose a complete room design as placement intent against real wall ids and real asset ids.",
            parameters: ROOM_DESIGN_TOOL_PARAMETERS as unknown as Record<string, unknown>,
          },
        },
      ],
      tool_choice: { type: "function", function: { name: ROOM_DESIGN_TOOL_NAME } },
    });
    const call = response.choices[0]?.message?.tool_calls?.[0];
    if (!call || call.type !== "function" || call.function.name !== ROOM_DESIGN_TOOL_NAME) {
      logRoomDesign("model_invalid", { reason: "no_tool_call" });
      return apiError("The AI did not return a room design. Try again.", 502, "ROOM_DESIGN_INVALID");
    }
    raw = JSON.parse(call.function.arguments);
  } catch (err) {
    if (err instanceof SyntaxError) {
      logRoomDesign("model_invalid", { reason: "json" });
      return apiError("The AI returned an unreadable room design. Try again.", 502, "ROOM_DESIGN_INVALID");
    }
    console.error("[room-design] OpenAI error:", err instanceof Error ? err.message : "unknown");
    return apiError("AI service unavailable. Try again later.", 503, "AI_UNAVAILABLE");
  }

  const parsed = parseRoomDesignPlan(normalizeModelPlanShape(raw));
  if (!parsed.ok) {
    logRoomDesign("model_invalid", { reason: "schema", issueCount: parsed.issues.length });
    return Response.json(
      {
        error: "The AI returned a room design that failed validation. Try again or rephrase.",
        code: "ROOM_DESIGN_INVALID",
        issues: parsed.issues,
      },
      { status: 422 },
    );
  }

  const resolution = resolveRoomDesignPlan({ plan: parsed.plan, context, catalog: catalog.entries });
  logRoomDesign("plan_generated", {
    cabinets: resolution.summary.cabinetCount,
    sceneAssets: resolution.summary.sceneAssetCount,
    unavailable: parsed.plan.unavailableAssets.length,
    errors: resolution.summary.errorCount,
    warnings: resolution.summary.warningCount,
    catalogSize: catalog.entries.length,
  });
  for (const i of resolution.issues) {
    if (i.code === "PLACEMENT_UNRESOLVED" || i.code === "ASSET_DEFINITION_NOT_FOUND") {
      logRoomDesign(i.code === "PLACEMENT_UNRESOLVED" ? "placement_unresolved" : "asset_unavailable", { code: i.code });
    }
  }

  return ok({
    mode: "room_design" as const,
    plan: parsed.plan,
    resolution,
    // The preview re-runs the SAME shared planner locally when the user
    // removes an item; Apply re-validates server-side regardless.
    context,
    catalog: catalog.entries,
  });
}
