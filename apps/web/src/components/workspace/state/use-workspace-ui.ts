import { create } from "zustand";
import { EMPTY_DRAW_CHAIN, type DrawChain, type WallVisibilityMode } from "@woodcraft/shared";

// Transient UI state for the Rooms workspace shell.
//
// This store deliberately holds ONLY view-preference state — never
// persistent domain data (that stays in useEditorStore) and never THREE.js
// objects (those live in the material factory cache). Nothing here is
// persisted across page loads yet; when we do persist it in a later
// milestone, this store gets a `hydrateFromLocalStorage` action.

export type ViewMode = "3d" | "2d" | "elevation" | "walkthrough";
// `architecture` is reachable when the architecture edit mode is on.
// `sceneAsset` is always reachable.
export type InspectorTab =
  | "cabinet"
  | "material"
  | "room"
  | "sceneAsset"
  | "architecture";
export type RenderQuality = "performance" | "realistic";
/** Scene Asset TransformControls mode. Scale drags the on-canvas gizmo
 *  handles to grow/shrink the instance; the commit path writes new
 *  per-axis multipliers into `SceneAssetInstance.scale`. */
export type SceneAssetTransformMode = "translate" | "rotate" | "scale";
/** Which architectural view is active for the Rooms workspace: pure
 *  cabinet/asset editing, or an architecture-editing mode with wall/
 *  opening selection + overlays. */
export type ArchitectureEditMode = "off" | "on";

/** Connected wall-drawing tool (2D plan + 3D floor), driven by the shared
 *  `addDrawChainPoint` state machine.
 *   · phase "idle"    — no draw in progress
 *   · phase "drawing" — clicks add chain points; close on the first point,
 *                       Enter finishes an open chain, Escape cancels
 *   · mode "append"   — new walls are added to the room
 *   · mode "outline"  — the closed/finished chain REPLACES the room walls
 */
export type DrawWallPhase = "idle" | "drawing";
export type DrawWallMode = "append" | "outline";
export interface DrawWallState {
  phase: DrawWallPhase;
  mode: DrawWallMode;
  chain: DrawChain;
}

interface WorkspaceUiState {
  activeView: ViewMode;
  inspectorTab: InspectorTab;
  /** Reserved for STEP 3. Not consumed by rendering in STEP 2. */
  renderQuality: RenderQuality;
  /** Fires when consumers should call the imperative "fit view" API on
   *  the R3F camera. Incremented on each request. */
  fitViewNonce: number;
  aiCopilotOpen: boolean;
  /** TransformControls mode for the currently-selected Scene Asset. */
  sceneAssetTransformMode: SceneAssetTransformMode;
  /** Editor architecture-mode toggle. When on: opening outlines render,
   *  the Architecture inspector tab becomes reachable, and wall/opening
   *  selection is enabled. When off: legacy cabinet-focused view. */
  architectureEditMode: ArchitectureEditMode;
  /** Independent of edit-mode: force overlay rendering regardless. Kept
   *  separate so a future "always show" view preference is distinct from
   *  the editing entry point. */
  showArchitectureOverlays: boolean;
  /** Multi-click draw-wall canvas tool. Only meaningful when
   *  architectureEditMode === "on". */
  drawWall: DrawWallState;
  /** 3D interior wall visibility (visualization only). */
  wallVisibility: WallVisibilityMode;
  /** 2D plan background grid. */
  planGrid: boolean;
  /** Walls highlighted from an actionable validation issue. */
  architectureHighlight: string[];

  setActiveView: (view: ViewMode) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setRenderQuality: (quality: RenderQuality) => void;
  requestFitView: () => void;
  setAiCopilotOpen: (open: boolean) => void;
  toggleAiCopilot: () => void;
  setSceneAssetTransformMode: (mode: SceneAssetTransformMode) => void;
  setArchitectureEditMode: (mode: ArchitectureEditMode) => void;
  setShowArchitectureOverlays: (visible: boolean) => void;
  startDrawWall: (mode?: DrawWallMode) => void;
  setDrawWallChain: (chain: DrawChain) => void;
  cancelDrawWall: () => void;
  setWallVisibility: (mode: WallVisibilityMode) => void;
  setPlanGrid: (on: boolean) => void;
  setArchitectureHighlight: (wallIds: string[]) => void;
}

/** 3D, 2D floor plan, and elevation views are all backed by the
 *  architecture domain. Walkthrough remains deferred. */
export const IMPLEMENTED_VIEW_MODES: readonly ViewMode[] = ["3d", "2d", "elevation"];

export const useWorkspaceUiStore = create<WorkspaceUiState>((set, get) => ({
  activeView: "3d",
  inspectorTab: "cabinet",
  renderQuality: "realistic",
  fitViewNonce: 0,
  aiCopilotOpen: false,
  sceneAssetTransformMode: "translate",
  architectureEditMode: "off",
  showArchitectureOverlays: false,
  drawWall: { phase: "idle", mode: "append", chain: EMPTY_DRAW_CHAIN },
  wallVisibility: "auto",
  planGrid: true,
  architectureHighlight: [],

  setActiveView: (view) => {
    if (!IMPLEMENTED_VIEW_MODES.includes(view)) return;
    set({ activeView: view });
  },
  setInspectorTab: (tab) => set({ inspectorTab: tab }),
  setRenderQuality: (quality) => set({ renderQuality: quality }),
  requestFitView: () => set({ fitViewNonce: get().fitViewNonce + 1 }),
  setAiCopilotOpen: (aiCopilotOpen) => set({ aiCopilotOpen }),
  toggleAiCopilot: () => set({ aiCopilotOpen: !get().aiCopilotOpen }),
  setSceneAssetTransformMode: (sceneAssetTransformMode) => set({ sceneAssetTransformMode }),
  setArchitectureEditMode: (architectureEditMode) =>
    // Turning architecture mode on implicitly enables overlays; turning
    // it off doesn't force overlays off (user preference wins).
    set((s) => ({
      architectureEditMode,
      showArchitectureOverlays:
        architectureEditMode === "on" ? true : s.showArchitectureOverlays,
      // Leaving architecture mode abandons any in-progress wall chain.
      drawWall:
        architectureEditMode === "off"
          ? { phase: "idle", mode: s.drawWall.mode, chain: EMPTY_DRAW_CHAIN }
          : s.drawWall,
      architectureHighlight: architectureEditMode === "off" ? [] : s.architectureHighlight,
    })),
  setShowArchitectureOverlays: (showArchitectureOverlays) => set({ showArchitectureOverlays }),
  startDrawWall: (mode = "append") =>
    set({ drawWall: { phase: "drawing", mode, chain: EMPTY_DRAW_CHAIN } }),
  setDrawWallChain: (chain) => set((s) => ({ drawWall: { ...s.drawWall, chain } })),
  cancelDrawWall: () =>
    set((s) => ({ drawWall: { phase: "idle", mode: s.drawWall.mode, chain: EMPTY_DRAW_CHAIN } })),
  setWallVisibility: (wallVisibility) => set({ wallVisibility }),
  setPlanGrid: (planGrid) => set({ planGrid }),
  setArchitectureHighlight: (architectureHighlight) => set({ architectureHighlight }),
}));
