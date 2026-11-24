import { describe, expect, it } from "vitest";
import { normalizeModelPlanShape, ROOM_DESIGN_SYSTEM_PROMPT, ROOM_DESIGN_TOOL_PARAMETERS } from "../prompt";
import { parseRoomDesignPlan, roomDesignPlanSchema } from "../schema";

const base = {
  schemaVersion: "1.0",
  concept: "Warm oak kitchen",
  roomType: "kitchen",
  primaryFinish: "light_oak",
  unavailableAssets: [],
  designNotes: [],
};

const wallCab = (clientId: string, wallId: string, extra: Record<string, unknown> = {}) => ({
  clientId,
  name: clientId,
  type: "base",
  width: 600,
  height: 876,
  depth: 610,
  placement: { kind: "wall", wallId, ...extra },
});

describe("RoomDesignPlan schema", () => {
  it("accepts a valid multi-wall plan with assets", () => {
    const r = parseRoomDesignPlan({
      ...base,
      cabinets: [
        wallCab("b1", "wall:south"),
        wallCab("b2", "wall:east", { offsetMm: 0 }),
        { ...wallCab("island", "x"), type: "island", placement: { kind: "free", relationship: { kind: "center_in_room" } } },
      ],
      sceneAssets: [
        { clientId: "sofa-1", assetDefinitionId: "def-sofa", placement: { kind: "floor", relationship: { kind: "face_wall", wallId: "wall:north" } } },
        { clientId: "art-1", assetDefinitionId: "def-art", placement: { kind: "wall", wallId: "wall:west" } },
      ],
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.plan.cabinets).toHaveLength(3);
      expect(r.plan.architectureOperations).toEqual([]);
      expect(r.plan.cabinets[0]!.parameters).toEqual({});
    }
  });

  it("rejects duplicate client ids across cabinets and assets", () => {
    const r = parseRoomDesignPlan({
      ...base,
      cabinets: [wallCab("x1", "wall:south")],
      sceneAssets: [{ clientId: "x1", assetDefinitionId: "d", placement: { kind: "floor", relationship: { kind: "center_in_room" } } }],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.join()).toContain('duplicate clientId "x1"');
  });

  it("rejects unsupported cabinet types", () => {
    const r = parseRoomDesignPlan({ ...base, cabinets: [{ ...wallCab("s", "wall:south"), type: "sofa" }], sceneAssets: [] });
    expect(r.ok).toBe(false);
  });

  it("rejects the legacy wallSide model and other unknown keys (strict)", () => {
    const r = parseRoomDesignPlan({ ...base, cabinets: [{ ...wallCab("b", "wall:south"), wallSide: "back" }], sceneAssets: [] });
    expect(r.ok).toBe(false);
    expect(parseRoomDesignPlan({ ...base, cabinets: [], sceneAssets: [], modelUrl: "x" }).ok).toBe(false);
  });

  it("rejects malformed placements", () => {
    const bad = [
      { kind: "wall" }, // no wallId
      { kind: "free" }, // neither position nor relationship
      { kind: "orbit", wallId: "wall:south" },
      { kind: "wall", wallId: "wall:south", offsetMm: "600" },
    ];
    for (const placement of bad) {
      expect(parseRoomDesignPlan({ ...base, cabinets: [{ ...wallCab("b", "x"), placement }], sceneAssets: [] }).ok).toBe(false);
    }
    expect(
      parseRoomDesignPlan({
        ...base,
        cabinets: [],
        sceneAssets: [{ clientId: "a", assetDefinitionId: "d", placement: { kind: "floor", relationship: { kind: "teleport" } } }],
      }).ok,
    ).toBe(false);
  });

  it("asset items must reference assetDefinitionId — never model URLs", () => {
    const r = parseRoomDesignPlan({
      ...base,
      cabinets: [],
      sceneAssets: [{ clientId: "a", glbUrl: "https://x/y.glb", placement: { kind: "floor", relationship: { kind: "center_in_room" } } }],
    });
    expect(r.ok).toBe(false);
  });

  it("unavailable assets parse with default quantity", () => {
    const r = parseRoomDesignPlan({ ...base, cabinets: [], sceneAssets: [], unavailableAssets: [{ category: "seating", description: "bar stool" }] });
    expect(r.ok && r.plan.unavailableAssets[0]!.quantity).toBe(1);
  });

  it("caps issue output for broken responses", () => {
    const r = parseRoomDesignPlan({ cabinets: Array.from({ length: 30 }, () => ({})) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.length).toBeLessThanOrEqual(12);
  });

  it("normalizeModelPlanShape strips keys irrelevant to the chosen kind (never invents values)", () => {
    const raw = {
      ...base,
      cabinets: [{ ...wallCab("b", "wall:south"), placement: { kind: "wall", wallId: "wall:south", positionMm: { x: 1, z: 1 }, relationship: null } }],
      sceneAssets: [
        {
          clientId: "s",
          assetDefinitionId: "d",
          placement: { kind: "floor", wallId: "wall:south", relationship: { kind: "in_front_of", targetClientId: "b", wallId: "wall:south" } },
        },
      ],
    };
    expect(roomDesignPlanSchema.safeParse(raw).success).toBe(false);
    const fixed = normalizeModelPlanShape(raw);
    const r = parseRoomDesignPlan(fixed);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.plan.sceneAssets[0]!.placement).toEqual({ kind: "floor", relationship: { kind: "in_front_of", targetClientId: "b" } });
    }
  });

  it("tool JSON schema requires the same top-level keys the prompt relies on", () => {
    expect(ROOM_DESIGN_TOOL_PARAMETERS.required).toEqual(
      expect.arrayContaining(["schemaVersion", "cabinets", "sceneAssets", "unavailableAssets"]),
    );
    expect(Object.keys(ROOM_DESIGN_TOOL_PARAMETERS.properties)).not.toContain("wallSide");
  });

  it("system prompt states the non-negotiable planning rules", () => {
    for (const rule of [
      "A sofa is NOT a cabinet",
      "A refrigerator is NOT a cabinet",
      "A table is NOT a cabinet",
      "A plant is NOT a cabinet",
      "A rug is NOT a cabinet",
      "Use ONLY wall ids",
      "Use ONLY assetDefinitionId",
      "unavailableAssets",
    ]) {
      expect(ROOM_DESIGN_SYSTEM_PROMPT).toContain(rule);
    }
  });
});
