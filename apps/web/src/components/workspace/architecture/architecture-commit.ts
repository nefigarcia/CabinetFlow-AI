"use client";

import { create } from "zustand";
import {
  collectWallReferences,
  getRoomArchitecture,
  withRoomArchitecture,
  type ArchitectureEditResult,
  type Room,
  type RoomArchitecture,
  type WallReference,
} from "@woodcraft/shared";
import { apiClient } from "@/lib/api";
import { useEditorStore } from "@/store/editor";
import { useSceneAssetsStore } from "@/store/sceneAssets";

// Single persistence path for Room.metadata.architecture edits (2D plan,
// 3D draw tool, Architecture inspector).
//
//   · Optimistic: the editor store's room updates immediately, so every
//     view (2D / 3D / elevation / inspector) reflects the edit at once.
//   · Serialized per room: at most ONE PATCH in flight; edits made while
//     it's in flight collapse to the LATEST full metadata (last write
//     wins — the route replaces `metadata` wholesale, so intermediate
//     states never need sending).
//   · Failure: if nothing newer is queued, the room reverts to the last
//     server-confirmed metadata and an error is surfaced.
//
// No Prisma / migration: this is the existing Room PATCH (server-side
// role guard: owner/admin/designer).

interface QueueState {
  projectId: string;
  inFlight: boolean;
  pending: Record<string, unknown> | null;
  confirmed: Room["metadata"];
}

const queues = new Map<string, QueueState>();

interface SaveState {
  saving: Record<string, boolean>;
  error: Record<string, string | null>;
  /** Last refused-edit explanation (e.g. "2 cabinets are attached…"). */
  notice: Record<string, string | null>;
  set(roomId: string, patch: Partial<{ saving: boolean; error: string | null; notice: string | null }>): void;
}

export const useArchitectureSaveStore = create<SaveState>((set) => ({
  saving: {},
  error: {},
  notice: {},
  set: (roomId, patch) =>
    set((s) => ({
      saving: "saving" in patch ? { ...s.saving, [roomId]: patch.saving! } : s.saving,
      error: "error" in patch ? { ...s.error, [roomId]: patch.error ?? null } : s.error,
      notice: "notice" in patch ? { ...s.notice, [roomId]: patch.notice ?? null } : s.notice,
    })),
}));

function liveRoom(roomId: string): Room | undefined {
  return useEditorStore.getState().rooms.find((r) => r.id === roomId);
}

/** Current architecture for a room, read from LIVE store state (never a
 *  stale render closure). */
export function readRoomArchitecture(roomId: string): RoomArchitecture | null {
  const room = liveRoom(roomId);
  return room ? getRoomArchitecture(room) : null;
}

export function commitRoomArchitecture(
  projectId: string,
  roomId: string,
  architecture: RoomArchitecture,
): void {
  const room = liveRoom(roomId);
  if (!room) return;
  let q = queues.get(roomId);
  if (!q) {
    q = { projectId, inFlight: false, pending: null, confirmed: room.metadata ?? null };
    queues.set(roomId, q);
  }
  q.projectId = projectId;
  const metadata = withRoomArchitecture(room.metadata, architecture);
  useEditorStore.getState().updateRoom(roomId, { metadata });
  q.pending = metadata;
  useArchitectureSaveStore.getState().set(roomId, { notice: null });
  void pump(roomId);
}

async function pump(roomId: string): Promise<void> {
  const q = queues.get(roomId);
  if (!q || q.inFlight || !q.pending) return;
  const body = q.pending;
  q.pending = null;
  q.inFlight = true;
  const save = useArchitectureSaveStore.getState();
  save.set(roomId, { saving: true, error: null });
  try {
    const updated = await apiClient.patch<Room>(`/projects/${q.projectId}/rooms/${roomId}`, {
      metadata: body,
    });
    q.confirmed = updated.metadata ?? body;
    if (!q.pending) useEditorStore.getState().updateRoom(roomId, { metadata: q.confirmed });
  } catch (e: unknown) {
    console.error("Save architecture failed:", e);
    if (!q.pending) useEditorStore.getState().updateRoom(roomId, { metadata: q.confirmed });
    save.set(roomId, {
      error:
        e instanceof Error && e.message
          ? `Couldn't save the room shape: ${e.message}`
          : "Couldn't save the room shape. Retry your change.",
    });
  } finally {
    q.inFlight = false;
    if (q.pending) void pump(roomId);
    else useArchitectureSaveStore.getState().set(roomId, { saving: false });
  }
}

/** Applies a pure edit result: commits on success, surfaces the refusal
 *  message otherwise. Returns whether it committed. */
export function applyArchitectureEdit(
  projectId: string,
  roomId: string,
  result: ArchitectureEditResult,
): boolean {
  if (result.ok) {
    commitRoomArchitecture(projectId, roomId, result.architecture);
    return true;
  }
  useArchitectureSaveStore.getState().set(roomId, { notice: result.message });
  return false;
}

/** Durable wall references in the room (cabinets + wall-attached scene
 *  assets), from live store state. */
export function readWallReferences(roomId: string): WallReference[] {
  const cabinets = useEditorStore.getState().cabinets.filter((c) => c.roomId === roomId);
  const sceneAssets = useSceneAssetsStore.getState().instances.filter((i) => i.roomId === roomId);
  return collectWallReferences({ cabinets, sceneAssets });
}

/** Height / thickness template for newly drawn walls. */
export function newWallTemplate(room: Room, architecture: RoomArchitecture) {
  return {
    heightMm: architecture.walls[0]?.heightMm ?? Number(room.height),
    thicknessMm: architecture.walls[0]?.thicknessMm ?? 50,
  };
}
