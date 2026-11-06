import type { Cabinet } from "../../types/cabinet";
import { getCabinetWallPlacement } from "../cabinets/wall-placement";
import {
  isWallAttached,
  normalizeInstancePlacement,
  type SceneAssetInstancePlacement,
} from "../sceneAssets/instance-placement";
import type { WallReference } from "./editing";

// Collects every durable wall-id reference held by cabinets
// (`parameters.wallPlacement.wallId`) and wall-attached scene-asset
// instances (`placement.wall.wallId`). Destructive wall edits (split /
// delete / replace) take this list and refuse instead of leaving a
// dangling id. Read-only — never rewrites cabinets or assets.

export function collectWallReferences(input: {
  cabinets: ReadonlyArray<Pick<Cabinet, "id" | "name" | "width" | "parameters">>;
  sceneAssets?: ReadonlyArray<{ id: string; placement?: SceneAssetInstancePlacement | null }>;
}): WallReference[] {
  const out: WallReference[] = [];
  for (const c of input.cabinets) {
    const placement = getCabinetWallPlacement(c);
    if (!placement) continue;
    out.push({
      kind: "cabinet",
      id: c.id,
      label: c.name,
      wallId: placement.wallId,
      spanMm: { startMm: placement.offsetMm, endMm: placement.offsetMm + Number(c.width) },
    });
  }
  for (const a of input.sceneAssets ?? []) {
    const placement = normalizeInstancePlacement(a.placement ?? undefined);
    if (!isWallAttached(placement)) continue;
    // Asset width isn't known at this layer → no span (treated as
    // blocking anywhere on the wall).
    out.push({ kind: "sceneAsset", id: a.id, label: "Scene asset", wallId: placement.wall.wallId });
  }
  return out;
}
