// AI Space Planner — public surface.
//
// AI understands intent; existing asset definitions provide reality; room
// architecture provides spatial truth; this deterministic domain validates
// placement. Manufacturing geometry is never touched here — resolved
// cabinets flow through the existing cabinet write path and compiler.

export * from "./config";
export * from "./schema";
export * from "./issues";
export type { Footprint } from "./geometry";
export {
  assetFacing,
  footprintCorners,
  footprintFromMinCorner,
  footprintFromTransform,
  footprintFromWallLocal,
  footprintInsidePolygon,
  footprintOutline,
  footprints2dOverlap,
  footprintsCollide,
  polygonCentroid,
  rotationYDegFacing,
  wallSolidFootprint,
} from "./geometry";
export * from "./wall-intervals";
export * from "./asset-catalog";
export * from "./context";
export * from "./planner";
export * from "./prompt";
export * from "./apply";
