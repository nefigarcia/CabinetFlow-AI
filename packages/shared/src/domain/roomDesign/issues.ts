// Typed planner issues for the AI Space Planner.
//
// Distinct from manufacturing validation, layout validation, and scene
// spatial warnings: every issue carries `source: "space_planner"` and
// speaks only about ROOM LAYOUT. A clean plan never implies manufacturing
// readiness.
//
// Apply policy: any `error` blocks Apply. `warning`s are shown for review
// and allow Apply.

export type PlannerIssueCode =
  | "WALL_NOT_FOUND"
  | "CABINET_DOES_NOT_FIT_WALL"
  | "CABINET_OVERLAPS_OPENING"
  | "CABINET_COLLISION"
  | "CABINET_EXCEEDS_WALL_HEIGHT"
  | "CABINET_OUTSIDE_ROOM"
  | "CABINET_PLACEMENT_UNSUPPORTED"
  | "CABINET_POSITION_ADJUSTED"
  | "CABINET_ELEVATION_ADJUSTED"
  | "CORNER_CABINET_UNVERIFIED"
  | "ASSET_DEFINITION_NOT_FOUND"
  | "ASSET_PLACEMENT_UNSUPPORTED"
  | "ASSET_PLACEMENT_CONVERTED"
  | "ASSET_OUTSIDE_ROOM"
  | "ASSET_INTERSECTS_WALL"
  | "ASSET_COLLISION"
  | "ASSET_OVERLAPS_OPENING"
  | "ASSET_EXCEEDS_WALL_HEIGHT"
  | "DOOR_CLEARANCE_CONFLICT"
  | "PLACEMENT_UNRESOLVED"
  | "PLACEMENT_ADJUSTED"
  | "TIGHT_CLEARANCE"
  | "RELATIONSHIP_TARGET_NOT_FOUND"
  | "RELATIONSHIP_CYCLE"
  | "OPENING_NOT_FOUND"
  | "ARCHITECTURE_OPERATION_DEFERRED"
  | "EMPTY_PLAN";

export type PlannerIssueSeverity = "error" | "warning";

export interface PlannerIssue {
  code: PlannerIssueCode;
  severity: PlannerIssueSeverity;
  source: "space_planner";
  message: string;
  /** Plan item the issue is about (cabinet or scene-asset clientId). */
  clientId?: string;
  wallId?: string;
  assetDefinitionId?: string;
}

export function plannerError(
  code: PlannerIssueCode,
  message: string,
  extra: Omit<PlannerIssue, "code" | "message" | "severity" | "source"> = {},
): PlannerIssue {
  return { code, severity: "error", source: "space_planner", message, ...extra };
}

export function plannerWarning(
  code: PlannerIssueCode,
  message: string,
  extra: Omit<PlannerIssue, "code" | "message" | "severity" | "source"> = {},
): PlannerIssue {
  return { code, severity: "warning", source: "space_planner", message, ...extra };
}

export function hasBlockingIssues(issues: readonly PlannerIssue[]): boolean {
  return issues.some((i) => i.severity === "error");
}
