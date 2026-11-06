"use client";

import { useEffect } from "react";
import {
  addDrawChainPoint,
  commitDrawChain,
  drawChainWallCount,
  listCorners,
  type DrawChain,
  type RoomArchitecture,
  type Vec2Mm,
} from "@woodcraft/shared";
import { useEditorStore } from "@/store/editor";
import { useWorkspaceUiStore } from "../state/use-workspace-ui";
import {
  applyArchitectureEdit,
  newWallTemplate,
  readRoomArchitecture,
  readWallReferences,
} from "./architecture-commit";

// Connected wall drawing — shared by the 2D plan and the 3D floor tool.
// Both views only translate pointer → world mm and call these; the chain
// lives in the workspace UI store and nothing persists until the chain
// closes (click on its first point) or Enter finishes it.

/** Snap context while drawing: anchor = last chain point (and the first,
 *  so the closing wall can square up); targets = every room corner plus
 *  the chain's own first point (to close exactly). */
export function drawSnapContext(architecture: RoomArchitecture, chain: DrawChain): {
  anchors: Vec2Mm[];
  targets: Vec2Mm[];
} {
  const pts = chain.points;
  const anchors = pts.length ? [pts[pts.length - 1]!, ...(pts.length > 1 ? [pts[0]!] : [])] : [];
  const targets = [...listCorners(architecture).map((c) => c.pointMm), ...(pts.length >= 3 ? [pts[0]!] : [])];
  return { anchors, targets };
}

export function addDrawPoint(projectId: string, roomId: string, pointMm: Vec2Mm, closeRadiusMm: number): void {
  const ui = useWorkspaceUiStore.getState();
  if (ui.drawWall.phase !== "drawing") return;
  const r = addDrawChainPoint(ui.drawWall.chain, pointMm, { closeRadiusMm });
  if (r.event === "ignored") return;
  ui.setDrawWallChain(r.chain);
  if (r.event === "closed") finishDrawChain(projectId, roomId);
}

/** Commits the current chain (append / outline). On refusal (e.g. an
 *  outline would orphan attached cabinets) the chain is kept so the user
 *  can read the message and press Esc. */
export function finishDrawChain(projectId: string, roomId: string): void {
  const ui = useWorkspaceUiStore.getState();
  const { chain, mode } = ui.drawWall;
  const room = useEditorStore.getState().rooms.find((r) => r.id === roomId);
  const arch = readRoomArchitecture(roomId);
  if (!room || !arch || drawChainWallCount(chain) === 0) {
    ui.cancelDrawWall();
    return;
  }
  const res = commitDrawChain(arch, chain, mode, newWallTemplate(room, arch), readWallReferences(roomId));
  if (applyArchitectureEdit(projectId, roomId, res)) ui.cancelDrawWall();
}

/** One global Enter / Escape handler for the draw tool (mounted once by
 *  the workspace). Ignores keys typed into form fields. */
export function useDrawWallKeyboard(projectId: string, roomId: string | null): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ui = useWorkspaceUiStore.getState();
      if (ui.drawWall.phase !== "drawing" || !roomId) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Escape") {
        e.preventDefault();
        ui.cancelDrawWall();
      } else if (e.key === "Enter") {
        e.preventDefault();
        finishDrawChain(projectId, roomId);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [projectId, roomId]);
}
