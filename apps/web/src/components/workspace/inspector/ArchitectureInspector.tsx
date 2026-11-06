"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ROOM_SHAPE_PRESETS,
  deleteWall,
  deriveDefaultRoomArchitecture,
  extractFloorPolygon,
  generateRoomShapePreset,
  getWallAngleDeg,
  getWallLengthMm,
  lostOpeningCount,
  moveWallEndpoint,
  polygonAabb,
  replaceWalls,
  setWallAngle,
  setWallLength,
  splitWall,
  validateArchitecture,
  type ArchitectureIssue,
  type CeilingVisibility,
  type DoorOpening,
  type Room,
  type RoomArchitecture,
  type RoomShapePreset,
  type WallDefinition,
  type WallOpening,
} from "@woodcraft/shared";
import { apiClient } from "@/lib/api";
import { useEditorStore } from "@/store/editor";
import { useWorkspaceUiStore } from "../state/use-workspace-ui";
import { useArchitectureEditing } from "../architecture/useArchitectureEditing";
import { finishDrawChain } from "../architecture/draw-actions";
import { readWallReferences } from "../architecture/architecture-commit";

// Architecture Inspector — right-panel content for the Architecture tab.
//
// Every architecture change goes through the ONE serialized commit path
// (architecture-commit.ts): optimistic store update, one PATCH in flight,
// latest-wins. Numeric fields commit once on blur / Enter (never per
// keystroke). Geometry edits use the shared topology-safe helpers, so
// changing an endpoint / length / angle moves the connected neighbour
// endpoint too. Destructive actions (split / delete / presets / outline)
// refuse rather than orphan cabinet or scene-asset wall references.
//
// Role: owner/admin/designer edit; viewers get a read-only view. The Room
// PATCH route enforces the same policy server-side.

interface Props {
  projectId: string;
  room: Room;
}

const CEILING_VISIBILITY_OPTIONS: readonly { value: CeilingVisibility; label: string }[] = [
  { value: "auto", label: "Auto (hide for interior view)" },
  { value: "visible", label: "Always visible" },
  { value: "hidden", label: "Always hidden" },
];

const btn =
  "text-xs bg-surface-100 hover:bg-surface-200 text-gray-200 py-1.5 rounded-md transition-colors disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-1 focus-visible:ring-brand-500";

export function ArchitectureInspector({ projectId, room }: Props) {
  const updateRoom = useEditorStore((s) => s.updateRoom);
  const selectWall = useEditorStore((s) => s.selectWall);
  const selectOpening = useEditorStore((s) => s.selectOpening);
  const selectedWallId = useEditorStore((s) => s.selectedWallId);
  const selectedOpeningId = useEditorStore((s) => s.selectedOpeningId);

  const drawWall = useWorkspaceUiStore((s) => s.drawWall);
  const startDrawWall = useWorkspaceUiStore((s) => s.startDrawWall);
  const cancelDrawWall = useWorkspaceUiStore((s) => s.cancelDrawWall);
  const setActiveView = useWorkspaceUiStore((s) => s.setActiveView);
  const highlight = useWorkspaceUiStore((s) => s.architectureHighlight);
  const setHighlight = useWorkspaceUiStore((s) => s.setArchitectureHighlight);

  const { architecture: arch, legacy, canEdit, saving, error, notice, setNotice, commit, apply } =
    useArchitectureEditing(projectId, room);
  const architecture = arch!;
  const [dimError, setDimError] = useState<string | null>(null);

  const issues = useMemo(() => validateArchitecture(architecture), [architecture]);
  // Drop stale issue highlights once the issue set changes.
  const issueKey = issues.map((i) => `${i.code}:${i.wallId ?? ""}`).join("|");
  useEffect(() => setHighlight([]), [issueKey, setHighlight]);

  const selectedWall = selectedWallId ? architecture.walls.find((w) => w.id === selectedWallId) : undefined;
  const selectedOpening =
    selectedWall && selectedOpeningId ? selectedWall.openings.find((o) => o.id === selectedOpeningId) : undefined;

  const mutate = (mutator: (a: RoomArchitecture) => RoomArchitecture) => commit(mutator(architecture));

  // Legacy rectangle dimensions live on the Room row (width/height/depth),
  // not in metadata.architecture.
  const persistRoomDimension = async (field: "width" | "height" | "depth", value: number) => {
    if (!canEdit || !Number.isFinite(value) || value <= 0) return;
    setDimError(null);
    try {
      const updated = await apiClient.patch<Room>(`/projects/${projectId}/rooms/${room.id}`, { [field]: value });
      updateRoom(room.id, { [field]: updated[field] ?? value } as Partial<Room>);
    } catch (e: unknown) {
      console.error("Save room dimension failed:", e);
      setDimError("Couldn't save room dimension. Retry your change.");
    }
  };

  const presetSize = () => {
    const poly = extractFloorPolygon(architecture);
    const box = poly && !legacy ? polygonAabb(poly) : null;
    return {
      widthMm: box ? box.max.x - box.min.x : Number(room.width),
      depthMm: box ? box.max.z - box.min.z : Number(room.depth),
      heightMm: architecture.walls[0]?.heightMm ?? Number(room.height),
      thicknessMm: architecture.walls[0]?.thicknessMm ?? 50,
    };
  };

  const applyPreset = (preset: RoomShapePreset) => {
    const walls = generateRoomShapePreset(preset, presetSize(), architecture.walls.map((w) => w.id));
    const lost = lostOpeningCount(architecture, walls);
    const label = ROOM_SHAPE_PRESETS.find((p) => p.id === preset)!.label;
    if (!legacy || lost > 0) {
      const msg = `Replace the current ${architecture.walls.length} walls with a ${label}?${lost ? ` ${lost} door/window opening${lost === 1 ? "" : "s"} on removed walls will be deleted.` : ""}`;
      if (!window.confirm(msg)) return;
    }
    if (apply(replaceWalls(architecture, walls, readWallReferences(room.id)))) selectWall(null);
  };

  const beginDraw = (mode: "append" | "outline") => {
    setActiveView("2d");
    startDrawWall(mode);
  };

  return (
    <div className="h-full flex flex-col">
      <div className="p-4 border-b border-surface-200 flex items-center justify-between">
        <div className="min-w-0">
          <h3 className="text-white text-sm font-semibold truncate">Architecture</h3>
          <p className="text-gray-500 text-xs">
            {architecture.walls.length} walls · {legacy ? "rectangle" : "custom shape"}
          </p>
        </div>
        {saving && <span className="text-gray-500 text-xs flex-shrink-0">saving…</span>}
      </div>

      {(error || dimError || notice) && (
        <div role="status" className="mx-3 mt-2 rounded-md px-2 py-1.5 text-[11px]" style={{ background: "rgba(220, 60, 60, 0.10)", border: "1px solid #6a2828", color: "#e07070" }}>
          {error ?? dimError ?? notice}
          {notice && !error && !dimError && (
            <button type="button" className="ml-2 underline" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          )}
        </div>
      )}

      {!canEdit && (
        <p className="mx-3 mt-2 text-[11px] text-gray-500">
          View only — owners, admins and designers can edit the room shape.
        </p>
      )}

      <div className="flex-1 min-h-0 overflow-auto p-4 space-y-5">
        {/* Room shape: presets + drawing */}
        {canEdit && (
          <section>
            <p className="text-gray-400 text-xs uppercase tracking-wider mb-2">Room shape</p>
            <div className="grid grid-cols-3 gap-1.5">
              {ROOM_SHAPE_PRESETS.map((p) => (
                <button key={p.id} type="button" className={btn} onClick={() => applyPreset(p.id)} title={`Replace the walls with a ${p.label} sized to the room`}>
                  {p.label}
                </button>
              ))}
            </div>
            {drawWall.phase === "drawing" ? (
              <div className="mt-2 rounded-md p-2 text-[11px] text-brand-400" style={{ background: "rgba(200,133,42,0.10)", border: "1px solid #6a5828" }}>
                <p className="mb-1.5">
                  {drawWall.mode === "outline" ? "Drawing a new room outline" : "Drawing walls"} in the 2D plan ·{" "}
                  {drawWall.chain.points.length} point{drawWall.chain.points.length === 1 ? "" : "s"}
                </p>
                <div className="flex gap-1.5">
                  <button type="button" className={`${btn} flex-1`} onClick={() => finishDrawChain(projectId, room.id)} disabled={drawWall.chain.points.length < 2}>
                    Finish (Enter)
                  </button>
                  <button type="button" className={`${btn} flex-1`} onClick={cancelDrawWall}>
                    Cancel (Esc)
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                <button type="button" className={btn} onClick={() => beginDraw("outline")} title="Draw a new outline in the 2D plan — click points, click the first point to close">
                  Draw outline
                </button>
                <button type="button" className={btn} onClick={() => beginDraw("append")} title="Add connected walls in the 2D plan">
                  Draw walls
                </button>
              </div>
            )}
          </section>
        )}

        {/* Legacy rectangle dimensions */}
        {legacy && (
          <section>
            <p className="text-gray-400 text-xs uppercase tracking-wider mb-2">
              Room dimensions <span className="ml-1 text-gray-600 normal-case">(rectangle)</span>
            </p>
            <div className="space-y-2">
              <NumberInput label="Width" unit="mm" value={Number(room.width)} disabled={!canEdit} onCommit={(v) => void persistRoomDimension("width", v)} />
              <NumberInput label="Height" unit="mm" value={Number(room.height)} disabled={!canEdit} onCommit={(v) => void persistRoomDimension("height", v)} />
              <NumberInput label="Depth" unit="mm" value={Number(room.depth)} disabled={!canEdit} onCommit={(v) => void persistRoomDimension("depth", v)} />
            </div>
            {canEdit && (
              <button
                type="button"
                onClick={() => commit(deriveDefaultRoomArchitecture(room))}
                className={`${btn} mt-3 w-full`}
                title="Snapshot the rectangle into editable walls. Dragging a corner in the 2D plan does the same automatically."
              >
                Convert to custom architecture
              </button>
            )}
          </section>
        )}

        {/* Ceiling */}
        <section>
          <p className="text-gray-400 text-xs uppercase tracking-wider mb-2">Ceiling visibility</p>
          <select
            value={architecture.ceiling?.visibility ?? "auto"}
            disabled={!canEdit}
            onChange={(e) => {
              const v = e.target.value as CeilingVisibility;
              mutate((a) => ({ ...a, ceiling: { ...a.ceiling, visibility: v } }));
            }}
            className="w-full bg-surface-100 border border-surface-300 rounded-md px-2 py-1.5 text-white text-sm focus:outline-none focus:ring-1 focus:ring-brand-500 disabled:opacity-60"
          >
            {CEILING_VISIBILITY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        </section>

        {/* Walls */}
        <section>
          <p className="text-gray-400 text-xs uppercase tracking-wider mb-2">Walls</p>
          <ul className="space-y-0.5">
            {architecture.walls.map((wall, i) => (
              <li key={wall.id}>
                <button
                  type="button"
                  onClick={() => selectWall(wall.id)}
                  className={[
                    "w-full text-left px-2 py-1.5 rounded-md text-xs transition-colors",
                    selectedWallId === wall.id
                      ? "bg-brand-500/20 text-brand-400"
                      : highlight.includes(wall.id)
                        ? "bg-red-500/10 text-red-300"
                        : "text-gray-400 hover:bg-surface-200 hover:text-white",
                  ].join(" ")}
                >
                  <span className="block font-medium">Wall {i + 1} <span className="text-gray-600 font-normal">· {wall.id}</span></span>
                  <span className="block text-[10px] text-gray-600 tabular-nums">
                    {Math.round(getWallLengthMm(wall))} mm · {Math.round(getWallAngleDeg(wall))}° · {wall.openings.length} opening{wall.openings.length === 1 ? "" : "s"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        {selectedWall && (
          <WallDetails
            key={selectedWall.id}
            wall={selectedWall}
            canEdit={canEdit}
            onGeometry={(result) => apply(result)}
            architecture={architecture}
            onPatch={(patch) => mutate((a) => patchWall(a, selectedWall.id, patch))}
            onAddOpening={(type) => mutate((a) => addOpening(a, selectedWall, type))}
            onSplit={(offsetMm) => apply(splitWall(architecture, selectedWall.id, offsetMm, readWallReferences(room.id)))}
            onDelete={(mode) => {
              const res = deleteWall(architecture, selectedWall.id, mode, readWallReferences(room.id));
              if (apply(res)) selectWall(null);
              return res.ok ? null : res;
            }}
            selectedOpeningId={selectedOpeningId}
            onSelectOpening={(openingId) => selectOpening(selectedWall.id, openingId)}
          />
        )}

        {selectedWall && selectedOpening && (
          <OpeningDetails
            key={selectedOpening.id}
            wall={selectedWall}
            opening={selectedOpening}
            canEdit={canEdit}
            onChange={(patch) => mutate((a) => patchOpening(a, selectedWall.id, selectedOpening.id, patch))}
            onDelete={() => mutate((a) => deleteOpening(a, selectedWall.id, selectedOpening.id))}
          />
        )}

        {/* Validation — click an issue to select / highlight what it's about */}
        {issues.length > 0 && (
          <section>
            <p className="text-gray-400 text-xs uppercase tracking-wider mb-2">
              Issues <span className="ml-1 text-gray-600 normal-case">({issues.length})</span>
            </p>
            <ul className="space-y-1">
              {issues.map((issue, idx) => (
                <ArchitectureIssueRow
                  key={idx}
                  issue={issue}
                  onSelect={() => {
                    if (issue.wallId && issue.openingId) selectOpening(issue.wallId, issue.openingId);
                    else if (issue.wallId) selectWall(issue.wallId);
                    setHighlight(issue.relatedWallIds ?? (issue.wallId ? [issue.wallId] : []));
                    setActiveView("2d");
                  }}
                />
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}

export function ArchitectureInspectorEmpty() {
  return (
    <div className="h-full flex items-center justify-center px-6">
      <p className="text-gray-600 text-xs text-center">Select a room to edit its architecture.</p>
    </div>
  );
}

// ── Wall details ───────────────────────────────────────────────────────

function WallDetails({
  wall,
  architecture,
  canEdit,
  onGeometry,
  onPatch,
  onAddOpening,
  onSplit,
  onDelete,
  selectedOpeningId,
  onSelectOpening,
}: {
  wall: WallDefinition;
  architecture: RoomArchitecture;
  canEdit: boolean;
  onGeometry: (result: ReturnType<typeof setWallLength>) => void;
  onPatch: (patch: Partial<WallDefinition>) => void;
  onAddOpening: (type: WallOpening["type"]) => void;
  onSplit: (offsetMm: number) => void;
  onDelete: (mode: "reconnect" | "leave-gap") => { message: string; code: string } | null;
  selectedOpeningId: string | null;
  onSelectOpening: (openingId: string) => void;
}) {
  const lengthMm = getWallLengthMm(wall);
  const [splitAt, setSplitAt] = useState(Math.round(lengthMm / 2));
  const [deleteState, setDeleteState] = useState<null | "confirm" | { message: string }>(null);
  useEffect(() => setSplitAt(Math.round(lengthMm / 2)), [lengthMm]);

  const point = (p: { x: number; z: number }, axis: "x" | "z", v: number) => ({ ...p, [axis]: v });

  return (
    <section>
      <p className="text-gray-400 text-xs uppercase tracking-wider mb-2 truncate">{wall.id}</p>

      <div className="grid grid-cols-2 gap-2 mb-1">
        <NumberInput label="Length" unit="mm" value={Math.round(lengthMm * 10) / 10} disabled={!canEdit} onCommit={(v) => onGeometry(setWallLength(architecture, wall.id, v))} />
        <NumberInput label="Angle" unit="°" step={0.5} value={Math.round(getWallAngleDeg(wall) * 100) / 100} disabled={!canEdit} onCommit={(v) => onGeometry(setWallAngle(architecture, wall.id, v))} />
      </div>
      <p className="text-[10px] text-gray-600 mb-3">Length and angle keep the START point fixed and move the end (the next wall follows).</p>

      <p className="text-[10px] text-gray-500 uppercase tracking-wider mb-1">Endpoints (mm)</p>
      <div className="grid grid-cols-2 gap-2 mb-3">
        <NumberInput label="Start X" unit="mm" value={wall.startMm.x} disabled={!canEdit} onCommit={(v) => onGeometry(moveWallEndpoint(architecture, wall.id, "start", point(wall.startMm, "x", v)))} />
        <NumberInput label="Start Z" unit="mm" value={wall.startMm.z} disabled={!canEdit} onCommit={(v) => onGeometry(moveWallEndpoint(architecture, wall.id, "start", point(wall.startMm, "z", v)))} />
        <NumberInput label="End X" unit="mm" value={wall.endMm.x} disabled={!canEdit} onCommit={(v) => onGeometry(moveWallEndpoint(architecture, wall.id, "end", point(wall.endMm, "x", v)))} />
        <NumberInput label="End Z" unit="mm" value={wall.endMm.z} disabled={!canEdit} onCommit={(v) => onGeometry(moveWallEndpoint(architecture, wall.id, "end", point(wall.endMm, "z", v)))} />
        <NumberInput label="Height" unit="mm" value={wall.heightMm} disabled={!canEdit} onCommit={(v) => v > 0 && onPatch({ heightMm: v })} />
        <NumberInput label="Thickness" unit="mm" value={wall.thicknessMm} disabled={!canEdit} onCommit={(v) => v > 0 && onPatch({ thicknessMm: v })} />
      </div>

      {canEdit && (
        <div className="flex gap-1.5 mb-3">
          <button type="button" onClick={() => onAddOpening("door")} className={`${btn} flex-1`}>+ Door</button>
          <button type="button" onClick={() => onAddOpening("window")} className={`${btn} flex-1`}>+ Window</button>
          <button type="button" onClick={() => onAddOpening("opening")} className={`${btn} flex-1`}>+ Opening</button>
        </div>
      )}

      {wall.openings.length === 0 ? (
        <p className="text-[10px] text-gray-600">No openings on this wall.</p>
      ) : (
        <ul className="space-y-0.5">
          {wall.openings.map((op) => (
            <li key={op.id}>
              <button
                type="button"
                onClick={() => onSelectOpening(op.id)}
                className={[
                  "w-full text-left px-2 py-1 rounded text-[11px] transition-colors",
                  selectedOpeningId === op.id ? "bg-brand-500/20 text-brand-400" : "text-gray-400 hover:bg-surface-200 hover:text-white",
                ].join(" ")}
              >
                <span className="capitalize font-medium">{op.type}</span>
                <span className="ml-1 text-gray-500 tabular-nums">· offset {op.offsetMm} mm · {op.widthMm} × {op.heightMm} mm</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {canEdit && (
        <>
          <div className="mt-4 flex items-end gap-1.5">
            <div className="flex-1">
              <NumberInput label="Split at (from start)" unit="mm" value={splitAt} onCommit={setSplitAt} />
            </div>
            <button type="button" className={`${btn} px-3`} onClick={() => onSplit(splitAt)} title="Split into two walls at this distance from the start. Blocked if a door/window or an attached cabinet/asset would straddle the split.">
              Split wall
            </button>
          </div>

          {deleteState === null ? (
            <button type="button" onClick={() => setDeleteState("confirm")} className="mt-3 w-full text-xs text-red-500 hover:text-red-400 hover:bg-surface-100 py-1.5 rounded-md transition-colors">
              Delete wall…
            </button>
          ) : (
            <div className="mt-3 rounded-md p-2 space-y-1.5" style={{ background: "rgba(220,60,60,0.06)", border: "1px solid #4a2626" }}>
              {typeof deleteState === "object" && <p className="text-[11px] text-red-300">{deleteState.message}</p>}
              {wall.openings.length > 0 && (
                <p className="text-[10px] text-gray-400">This also removes its {wall.openings.length} opening{wall.openings.length === 1 ? "" : "s"}.</p>
              )}
              <div className="flex gap-1.5">
                {deleteState === "confirm" && (
                  <button
                    type="button"
                    className={`${btn} flex-1 text-red-300`}
                    onClick={() => {
                      const err = onDelete("reconnect");
                      if (err) setDeleteState(err.code === "RECONNECT_AMBIGUOUS" ? { message: err.message } : null);
                    }}
                    title="Remove the wall and extend the neighbouring walls to meet"
                  >
                    Delete &amp; reconnect
                  </button>
                )}
                <button
                  type="button"
                  className={`${btn} flex-1 text-red-300`}
                  onClick={() => {
                    onDelete("leave-gap");
                    setDeleteState(null);
                  }}
                  title="Remove only this wall; the footprint is left open"
                >
                  Delete only (leave gap)
                </button>
                <button type="button" className={`${btn} px-2`} onClick={() => setDeleteState(null)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function OpeningDetails({
  wall,
  opening,
  canEdit,
  onChange,
  onDelete,
}: {
  wall: WallDefinition;
  opening: WallOpening;
  canEdit: boolean;
  onChange: (patch: Partial<WallOpening>) => void;
  onDelete: () => void;
}) {
  const set = (patch: Record<string, unknown>) => onChange(patch as Partial<WallOpening>);
  return (
    <section>
      <p className="text-gray-400 text-xs uppercase tracking-wider mb-2 capitalize">{opening.type} details</p>
      <div className="space-y-2">
        <NumberInput label="Offset along wall" unit="mm" value={opening.offsetMm} disabled={!canEdit} onCommit={(v) => set({ offsetMm: v })} />
        <NumberInput label="Width" unit="mm" value={opening.widthMm} disabled={!canEdit} onCommit={(v) => set({ widthMm: v })} />
        <NumberInput label="Height" unit="mm" value={opening.heightMm} disabled={!canEdit} onCommit={(v) => set({ heightMm: v })} />
        {opening.type === "window" && (
          <NumberInput label="Sill height" unit="mm" value={opening.sillHeightMm} disabled={!canEdit} onCommit={(v) => set({ sillHeightMm: v })} />
        )}
        {opening.type === "opening" && (
          <NumberInput label="Sill height" unit="mm" value={opening.sillHeightMm ?? 0} disabled={!canEdit} onCommit={(v) => set({ sillHeightMm: v })} />
        )}
        {opening.type === "door" && <DoorSwingFields door={opening as DoorOpening} disabled={!canEdit} onChange={onChange} />}
      </div>
      {canEdit && (
        <button type="button" onClick={onDelete} className="mt-3 w-full text-xs text-red-500 hover:text-red-400 hover:bg-surface-100 py-1 rounded-md transition-colors">
          Delete {opening.type}
        </button>
      )}
      <p className="mt-2 text-[10px] text-gray-600">
        Wall {wall.id} · length {Math.round(getWallLengthMm(wall))} mm · drag the marker in the 2D plan to slide it
      </p>
    </section>
  );
}

function DoorSwingFields({
  door,
  disabled,
  onChange,
}: {
  door: DoorOpening;
  disabled: boolean;
  onChange: (patch: Partial<WallOpening>) => void;
}) {
  const cls =
    "w-full bg-surface-100 border border-surface-300 rounded-md px-2 py-1.5 text-white text-sm focus:outline-none focus:ring-1 focus:ring-brand-500 disabled:opacity-60";
  return (
    <div className="grid grid-cols-2 gap-2 pt-1">
      <div>
        <label className="block text-xs text-gray-400 mb-1">Hinge side</label>
        <select value={door.hingeSide ?? "left"} disabled={disabled} onChange={(e) => onChange({ hingeSide: e.target.value as "left" | "right" } as Partial<WallOpening>)} className={cls}>
          <option value="left">Left</option>
          <option value="right">Right</option>
        </select>
      </div>
      <div>
        <label className="block text-xs text-gray-400 mb-1">Swing</label>
        <select value={door.swingDirection ?? "inward"} disabled={disabled} onChange={(e) => onChange({ swingDirection: e.target.value as "inward" | "outward" } as Partial<WallOpening>)} className={cls}>
          <option value="inward">Inward</option>
          <option value="outward">Outward</option>
        </select>
      </div>
    </div>
  );
}

function ArchitectureIssueRow({ issue, onSelect }: { issue: ArchitectureIssue; onSelect: () => void }) {
  const color = issue.severity === "error" ? "#e07070" : "#c8852a";
  const bg = issue.severity === "error" ? "rgba(220, 60, 60, 0.08)" : "rgba(200, 133, 42, 0.08)";
  const border = issue.severity === "error" ? "#6a2828" : "#6a5828";
  const actionable = !!issue.wallId;
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        disabled={!actionable}
        className="w-full text-left rounded-md px-2 py-1.5 text-[11px] flex items-start gap-1.5 disabled:cursor-default focus:outline-none focus-visible:ring-1 focus-visible:ring-brand-500"
        style={{ background: bg, border: `1px solid ${border}`, color }}
        title={actionable ? "Show in the 2D plan" : issue.code}
      >
        <span aria-hidden className="mt-px">{issue.severity === "error" ? "✕" : "⚠"}</span>
        <span className="min-w-0">{issue.message}</span>
      </button>
    </li>
  );
}

/** Numeric field that commits ONCE on blur / Enter (Esc reverts). */
function NumberInput({
  label,
  unit,
  value,
  onCommit,
  disabled = false,
  step = 1,
}: {
  label: string;
  unit: string;
  value: number;
  onCommit: (v: number) => void;
  disabled?: boolean;
  step?: number;
}) {
  const [text, setText] = useState(String(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(String(value));
  }, [value, focused]);

  const commit = () => {
    const v = Number(text);
    if (text.trim() !== "" && Number.isFinite(v) && v !== value) onCommit(v);
    else setText(String(value));
  };

  return (
    <div>
      <label className="block text-xs text-gray-400 mb-1">
        {label} ({unit})
      </label>
      <input
        type="number"
        value={text}
        step={step}
        disabled={disabled}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          commit();
        }}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            setText(String(value));
            (e.target as HTMLInputElement).blur();
          }
        }}
        className="w-full bg-surface-100 border border-surface-300 rounded-md px-2 py-1.5 text-white text-sm focus:outline-none focus:ring-1 focus:ring-brand-500 disabled:opacity-60 tabular-nums"
      />
    </div>
  );
}

// ── Pure state helpers ─────────────────────────────────────────────────

function addOpening(arch: RoomArchitecture, wall: WallDefinition, type: WallOpening["type"]): RoomArchitecture {
  const wallLength = getWallLengthMm(wall);
  const widthMm = type === "door" ? 900 : type === "window" ? 1200 : 900;
  const heightMm = type === "door" ? 2100 : type === "window" ? 1200 : 2000;
  const offsetMm = Math.max(0, Math.round((wallLength - widthMm) / 2));
  const base = `${wall.id}:${type}`;
  const existing = new Set(wall.openings.map((o) => o.id));
  let i = 1;
  while (existing.has(`${base}:${i}`)) i++;
  const id = `${base}:${i}`;
  const opening: WallOpening =
    type === "door"
      ? { id, type: "door", offsetMm, widthMm, heightMm }
      : type === "window"
        ? { id, type: "window", offsetMm, widthMm, heightMm, sillHeightMm: 900 }
        : { id, type: "opening", offsetMm, widthMm, heightMm };
  return {
    ...arch,
    walls: arch.walls.map((w) => (w.id === wall.id ? { ...w, openings: [...w.openings, opening] } : w)),
  };
}

function patchOpening(arch: RoomArchitecture, wallId: string, openingId: string, patch: Partial<WallOpening>): RoomArchitecture {
  return {
    ...arch,
    walls: arch.walls.map((w) =>
      w.id !== wallId
        ? w
        : { ...w, openings: w.openings.map((op) => (op.id === openingId ? ({ ...op, ...patch } as WallOpening) : op)) },
    ),
  };
}

function deleteOpening(arch: RoomArchitecture, wallId: string, openingId: string): RoomArchitecture {
  return {
    ...arch,
    walls: arch.walls.map((w) => (w.id !== wallId ? w : { ...w, openings: w.openings.filter((op) => op.id !== openingId) })),
  };
}

/** Non-geometric wall fields (height / thickness). Geometry goes through
 *  the topology-safe helpers instead. */
function patchWall(arch: RoomArchitecture, wallId: string, patch: Pick<Partial<WallDefinition>, "heightMm" | "thicknessMm">): RoomArchitecture {
  return { ...arch, walls: arch.walls.map((w) => (w.id === wallId ? { ...w, ...patch } : w)) };
}
