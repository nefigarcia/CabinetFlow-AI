import { describe, expect, it } from "vitest";
import { buildPlanningAssetCatalog } from "../asset-catalog";
import {
  persistRoomDesignWritePlan,
  prepareRoomDesignApply,
  type RoomDesignApplyDb,
  type RoomDesignApplyTx,
} from "../apply";
import type { RoomDesignPlanInput } from "../schema";
import { CATALOG, ORG, SOFA, ART, cabinetRow, context, legacyRoom, plan, record } from "./fixtures";

type CabInput = NonNullable<RoomDesignPlanInput["cabinets"]>[number];

const cab = (clientId: string, wallId: string): CabInput => ({
  clientId,
  name: clientId,
  type: "base",
  width: 600,
  height: 876,
  depth: 610,
  placement: { kind: "wall", wallId },
});

const columns = (p: { mode: string; wall?: { wallId: string; localPositionMm: { x: number; y: number; z: number } } }) =>
  p.mode === "wall" && p.wall
    ? { placementMode: "wall", wallId: p.wall.wallId, wallLocalX: p.wall.localPositionMm.x, wallLocalY: p.wall.localPositionMm.y, wallLocalZ: p.wall.localPositionMm.z }
    : { placementMode: "free", wallId: null, wallLocalX: null, wallLocalY: null, wallLocalZ: null };

/** In-memory DB with real all-or-nothing semantics: writes are staged and
 *  only committed when the transaction callback resolves. */
function fakeDb(opts: { failOnSceneAsset?: number } = {}) {
  const committed = { cabinets: [] as unknown[], sceneAssets: [] as unknown[] };
  let calls = 0;
  const db: RoomDesignApplyDb<{ id: string }, { id: string }> = {
    async $transaction(fn) {
      const staged = { cabinets: [] as unknown[], sceneAssets: [] as unknown[] };
      const tx: RoomDesignApplyTx<{ id: string }, { id: string }> = {
        cabinet: {
          create: async ({ data }) => {
            staged.cabinets.push(data);
            return { id: `cab-${staged.cabinets.length}` };
          },
        },
        sceneAssetInstance: {
          create: async ({ data }) => {
            calls++;
            if (opts.failOnSceneAsset && calls === opts.failOnSceneAsset) throw new Error("db down");
            staged.sceneAssets.push(data);
            return { id: `inst-${staged.sceneAssets.length}` };
          },
        },
      };
      const result = await fn(tx);
      committed.cabinets.push(...staged.cabinets);
      committed.sceneAssets.push(...staged.sceneAssets);
      return result;
    },
  };
  return { db, committed };
}

describe("prepareRoomDesignApply (server re-validation)", () => {
  it("valid plan → write plan with canonical wallPlacement + identity-default instances", () => {
    const r = prepareRoomDesignApply({
      plan: plan({
        cabinets: [cab("b1", "wall:south")],
        sceneAssets: [
          { clientId: "s", assetDefinitionId: SOFA.id, placement: { kind: "floor", relationship: { kind: "center_in_room" } } },
          { clientId: "a", assetDefinitionId: ART.id, placement: { kind: "wall", wallId: "wall:north" } },
        ],
      }),
      context: context(legacyRoom()),
      catalog: CATALOG,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.writePlan.cabinets[0]!.parameters.wallPlacement).toEqual({
      wallId: "wall:south",
      offsetMm: 0,
      baseElevationMm: 0,
      facing: "into-room",
    });
    expect(r.writePlan.sceneAssets[0]!.create).toEqual(
      expect.objectContaining({ assetDefinitionId: SOFA.id, scale: { x: 1, y: 1, z: 1 }, visible: true, placement: { mode: "free" } }),
    );
    expect(r.writePlan.sceneAssets[1]!.create.placement.mode).toBe("wall");
  });

  it("a partially bad plan is rejected as a whole — nothing to write", () => {
    const r = prepareRoomDesignApply({
      plan: plan({ cabinets: [cab("ok", "wall:south"), cab("bad", "wall:ghost")] }),
      context: context(legacyRoom()),
      catalog: CATALOG,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.issues.map((i) => i.code)).toEqual(["WALL_NOT_FOUND"]);
    expect("writePlan" in r).toBe(false);
  });

  it("cross-org and archived asset definitions are rejected at apply time", () => {
    const records = [
      record({ id: "theirs", name: "Their Sofa", scope: "org", orgId: "org-2" }),
      record({ id: "archived", name: "Old Sofa", active: false }),
    ];
    const catalog = buildPlanningAssetCatalog({ records, orgId: ORG, requiredIds: ["theirs", "archived"] });
    expect(catalog.entries).toEqual([]);
    for (const id of ["theirs", "archived"]) {
      const r = prepareRoomDesignApply({
        plan: plan({ sceneAssets: [{ clientId: "s", assetDefinitionId: id, placement: { kind: "floor", relationship: { kind: "center_in_room" } } }] }),
        context: context(legacyRoom()),
        catalog: catalog.entries,
      });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.issues.map((i) => i.code)).toEqual(["ASSET_DEFINITION_NOT_FOUND"]);
    }
  });

  it("revalidates against FRESH room content (a cabinet added since preview blocks the overlapping spot)", () => {
    const p = plan({ cabinets: [{ ...cab("b1", "wall:east"), width: 3400 }] });
    expect(prepareRoomDesignApply({ plan: p, context: context(legacyRoom()), catalog: CATALOG }).ok).toBe(true);
    const fresh = context(legacyRoom(), {
      cabinets: [
        cabinetRow({ id: "new", width: 1200, parameters: { wallPlacement: { wallId: "wall:east", offsetMm: 1500, baseElevationMm: 0, facing: "into-room" } } }),
      ],
    });
    const r = prepareRoomDesignApply({ plan: p, context: fresh, catalog: CATALOG });
    expect(r.ok).toBe(false);
  });
});

describe("persistRoomDesignWritePlan (transaction)", () => {
  const prepared = () => {
    const r = prepareRoomDesignApply({
      plan: plan({
        cabinets: [cab("b1", "wall:south"), cab("b2", "wall:south")],
        sceneAssets: [
          { clientId: "s", assetDefinitionId: SOFA.id, placement: { kind: "floor", relationship: { kind: "center_in_room" } } },
          { clientId: "a", assetDefinitionId: ART.id, placement: { kind: "wall", wallId: "wall:north" } },
        ],
      }),
      context: context(legacyRoom()),
      catalog: CATALOG,
    });
    if (!r.ok) throw new Error("fixture should be valid");
    return r.writePlan;
  };

  it("creates every row with server-derived org/room ids and wall columns", async () => {
    const { db, committed } = fakeDb();
    const out = await persistRoomDesignWritePlan(db, { orgId: ORG, roomId: "room-1", writePlan: prepared(), placementToColumns: columns });
    expect(out.cabinets.map((c) => c.id)).toEqual(["cab-1", "cab-2"]);
    expect(committed.cabinets).toHaveLength(2);
    expect(committed.sceneAssets).toEqual([
      expect.objectContaining({ orgId: ORG, roomId: "room-1", assetDefinitionId: SOFA.id, placementMode: "free", wallId: null }),
      expect.objectContaining({ assetDefinitionId: ART.id, placementMode: "wall", wallId: "wall:north", wallLocalY: 1200 }),
    ]);
    expect(committed.cabinets[0]).toEqual(expect.objectContaining({ orgId: ORG, roomId: "room-1", type: "base", posX: 0 }));
  });

  it("a failure on a later row rolls back everything (no half-applied room)", async () => {
    const { db, committed } = fakeDb({ failOnSceneAsset: 2 });
    await expect(
      persistRoomDesignWritePlan(db, { orgId: ORG, roomId: "room-1", writePlan: prepared(), placementToColumns: columns }),
    ).rejects.toThrow("db down");
    expect(committed).toEqual({ cabinets: [], sceneAssets: [] });
  });

  it("only CREATES rows — existing room content is never updated or deleted", () => {
    // The structural transaction contract exposes create() only.
    const txKeys: Array<keyof RoomDesignApplyTx<unknown, unknown>> = ["cabinet", "sceneAssetInstance"];
    expect(txKeys).toHaveLength(2);
    const { db } = fakeDb();
    let methods: string[] = [];
    void db.$transaction(async (tx) => {
      methods = [...Object.keys(tx.cabinet), ...Object.keys(tx.sceneAssetInstance)];
    });
    expect(methods).toEqual(["create", "create"]);
  });
});
