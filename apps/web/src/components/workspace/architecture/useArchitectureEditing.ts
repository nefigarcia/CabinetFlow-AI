"use client";

import { useCallback, useMemo } from "react";
import {
  getRoomArchitecture,
  isLegacyRoomArchitecture,
  type ArchitectureEditResult,
  type Room,
  type RoomArchitecture,
} from "@woodcraft/shared";
import { useAuthStore } from "@/store/auth";
import { canMutateDesignContent } from "@/lib/authz";
import { useWorkspaceUiStore } from "../state/use-workspace-ui";
import {
  applyArchitectureEdit,
  commitRoomArchitecture,
  useArchitectureSaveStore,
} from "./architecture-commit";

/** View-side handle on a room's architecture: the current value, role
 *  gate, save status, and the single commit path. `canEdit` is UI
 *  convenience only — the Room PATCH route enforces the same policy. */
export function useArchitectureEditing(projectId: string, room: Room | undefined) {
  const role = useAuthStore((s) => s.user?.role);
  const archMode = useWorkspaceUiStore((s) => s.architectureEditMode);
  const roomId = room?.id ?? "";
  const saving = useArchitectureSaveStore((s) => s.saving[roomId] ?? false);
  const error = useArchitectureSaveStore((s) => s.error[roomId] ?? null);
  const notice = useArchitectureSaveStore((s) => s.notice[roomId] ?? null);
  const setStatus = useArchitectureSaveStore((s) => s.set);

  const architecture: RoomArchitecture | null = useMemo(
    () => (room ? getRoomArchitecture(room) : null),
    [room],
  );
  const legacy = room ? isLegacyRoomArchitecture(room) : true;
  const canEdit = canMutateDesignContent(role);

  const commit = useCallback(
    (next: RoomArchitecture) => {
      if (room && canEdit) commitRoomArchitecture(projectId, room.id, next);
    },
    [projectId, room, canEdit],
  );
  const apply = useCallback(
    (result: ArchitectureEditResult) =>
      room && canEdit ? applyArchitectureEdit(projectId, room.id, result) : false,
    [projectId, room, canEdit],
  );
  const setNotice = useCallback(
    (msg: string | null) => roomId && setStatus(roomId, { notice: msg }),
    [roomId, setStatus],
  );

  return {
    architecture,
    legacy,
    canEdit,
    /** Direct-manipulation is only live in architecture mode. */
    interactive: canEdit && archMode === "on",
    saving,
    error,
    notice,
    setNotice,
    commit,
    apply,
  };
}
