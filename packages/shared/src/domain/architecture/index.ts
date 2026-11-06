// Public surface of the Room Architecture Engine.
//
// Kept SEPARATE from Cabinet Domain (manufacturing geometry) and Scene
// Assets (visualization). Architecture defines the room ITSELF — walls,
// floor, ceiling, openings. Cabinets and scene assets are placed within
// the space this domain defines.

export type {
  CeilingDefinition,
  CeilingVisibility,
  DoorOpening,
  FloorDefinition,
  GenericOpening,
  RoomArchitecture,
  Vec2Mm,
  WallDefinition,
  WallOpening,
  WallOpeningType,
  WindowOpening,
} from "./types";
export { ROOM_ARCHITECTURE_SCHEMA_VERSION } from "./types";

export { roomArchitectureSchema } from "./schema";

export {
  LEGACY_WALL_IDS,
  LEGACY_WALL_THICKNESS_MM,
  deriveDefaultRoomArchitecture,
} from "./legacy-adapter";

export type { WallFrame, WallLocalPoint, WorldPointMm } from "./wall-math";
export {
  ANGLE_EPSILON,
  getWallFrame,
  getWallLengthMm,
  wallLocalToWorld,
  worldToWallLocal,
} from "./wall-math";

export type { CompiledOpening, CompiledWall, WallSegment } from "./wall-compiler";
export { compileArchitecture, compileWall } from "./wall-compiler";

export type { ArchitectureIssue, ArchitectureIssueCode } from "./validation";
export {
  validateArchitecture,
  validateArchitectureTopology,
  validateOpening,
  validateWall,
} from "./validation";

export type { FloorPolygon, PolygonWinding, Triangle2 } from "./polygon";
export {
  endpointGaps,
  extractFloorPolygon,
  pointInPolygon,
  polygonAabb,
  polygonSelfIntersections,
  polygonSignedArea2,
  polygonWinding,
  segmentsCrossProperly,
  triangulatePolygon,
  triangulatePolygonFan,
  trianglesArea,
} from "./polygon";

export type { DoorSwingGeometry } from "./door-swing";
export { getDoorSwingGeometry } from "./door-swing";

export type { WallElevationGeometry } from "./wall-elevation";
export {
  getWallElevationFrame,
  getWallElevationGeometry,
  getWallElevationGeometryById,
} from "./wall-elevation";

export {
  ROOM_ARCHITECTURE_METADATA_KEY,
  getRoomArchitecture,
  isLegacyRoomArchitecture,
  withRoomArchitecture,
} from "./metadata-adapter";

// Room Architecture Editor 2.0 — topology-safe editing (pure).
export type {
  ArchitectureCorner,
  ArchitectureEditErrorCode,
  ArchitectureEditResult,
  DeleteWallMode,
  WallEndpoint,
  WallEndpointRef,
  WallReference,
} from "./editing";
export {
  MIN_WALL_LENGTH_MM,
  WALL_CONNECTION_TOLERANCE_MM,
  deleteWall,
  findCornerForEndpoint,
  getWallAngleDeg,
  isArchitectureClosed,
  listCorners,
  lostOpeningCount,
  moveCorner,
  moveWallEnd,
  moveWallEndpoint,
  moveWallParallel,
  moveWallParallelByVector,
  moveWallStart,
  nextCustomWallId,
  replaceWalls,
  setWallAngle,
  setWallLength,
  splitWall,
} from "./editing";
export { collectWallReferences } from "./references";
export type { PlanSnapGuide, PlanSnapOptions, PlanSnapResult } from "./snapping";
export { snapPlanPoint } from "./snapping";
export type { DrawChain, DrawChainEvent, DrawChainMode, DrawChainWallOptions } from "./draw-chain";
export {
  EMPTY_DRAW_CHAIN,
  addDrawChainPoint,
  commitDrawChain,
  drawChainToWalls,
  drawChainWallCount,
} from "./draw-chain";
export type { RoomShapePreset, RoomShapeSize } from "./presets";
export { ROOM_SHAPE_PRESETS, generateRoomShapePreset, roomShapePresetPoints } from "./presets";
export type { WallVisibilityMode, WallVisibilityState } from "./wall-visibility";
export {
  WALL_VISIBILITY_MODES,
  cameraSideOfWall,
  computeWallVisibility,
  isWallOccludingView,
} from "./wall-visibility";

export type { ArchitectureSpatialCode, ArchitectureSpatialIssue } from "./spatial-bridge";
export {
  getRoomFloorFootprint,
  getWallSegmentAabb,
  validateAssetAgainstArchitecture,
} from "./spatial-bridge";

export type { CabinetBridgeIssue, CabinetBridgeIssueCode } from "./cabinet-bridge";
export {
  detectCabinetsVsOpenings,
  detectSceneAssetVsCabinet,
  getCabinetAabb,
} from "./cabinet-bridge";

export type {
  ResolvedWallAttachedTransform,
  ResolveWallAttachedInput,
} from "./wall-attachment-resolver";
export {
  resolveWallAttachedSceneAssetTransform,
  resolveWithWall,
} from "./wall-attachment-resolver";

export type { WallRenderTransform } from "./wall-render-transform";
export {
  getExteriorFaceWorldPointMm,
  getInteriorFaceWorldPointMm,
  getWallRenderTransform,
} from "./wall-render-transform";
