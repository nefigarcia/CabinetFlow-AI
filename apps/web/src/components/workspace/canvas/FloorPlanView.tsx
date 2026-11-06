"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildCabinetRuns,
  compileArchitecture,
  extractFloorPolygon,
  getDoorSwingGeometry,
  getWallFrame,
  getWallLengthMm,
  listCorners,
  moveCorner,
  moveWallParallelByVector,
  snapPlanPoint,
  validateArchitecture,
  wallLocalToWorld,
  type ArchitectureEditResult,
  type PlanSnapGuide,
  type Room,
  type RoomArchitecture,
  type Vec2Mm,
  type WallDefinition,
} from "@woodcraft/shared";
import { useEditorStore } from "@/store/editor";
import { useWorkspaceUiStore } from "../state/use-workspace-ui";
import { useArchitectureEditing } from "../architecture/useArchitectureEditing";
import { addDrawPoint, drawSnapContext } from "../architecture/draw-actions";

// 2D floor plan — the PRIMARY room-shape editing surface. Pure SVG, no R3F.
// Consumes the same shared architecture compiler as the 3D renderer so the
// two views can't disagree.
//
// Architecture mode (owner/admin/designer):
//   · corner handles — drag a logical corner (both wall endpoints move)
//   · drag a SELECTED wall's body — parallel move, neighbours follow
//   · drag an opening marker along its wall (offsetMm only)
//   · Draw tool — connected chain (click…, first point closes, Enter, Esc)
// Snapping: endpoints + horizontal/vertical magnetism by default;
// hold Shift for 15° angle steps, Alt for free placement.
// Drags are LOCAL previews; exactly one commit on pointer-up; Esc cancels.
// Self-intersecting previews are allowed and committed with a warning
// (user intent preserved; validation surfaces the problem).

interface Props {
  projectId: string;
  room: Room;
}

const PADDING_MM = 600;
const WALL_STROKE = "#7a7a7a";
const WALL_HOVER = "#a8a29a";
const WALL_STROKE_SELECTED = "#c8852a";
const WALL_STROKE_ISSUE = "#d05050";
const OPENING_COLOR: Record<"door" | "window" | "opening", string> = {
  door: "#c8852a",
  window: "#6ab5c8",
  opening: "#9a9288",
};
const DIM_COLOR = "#8a8080";
const HANDLE_PX = 7;
const SNAP_ENDPOINT_PX = 12;
const SNAP_AXIS_PX = 9;
const DRAG_THRESHOLD_PX = 3;

type Drag =
  | { kind: "corner"; cornerId: string; base: RoomArchitecture; startClient: Vec2Mm; moved: boolean }
  | { kind: "wall"; wallId: string; base: RoomArchitecture; startMm: Vec2Mm; startClient: Vec2Mm; moved: boolean }
  | {
      kind: "opening";
      wallId: string;
      openingId: string;
      base: RoomArchitecture;
      startMm: Vec2Mm;
      startOffset: number;
      startClient: Vec2Mm;
      moved: boolean;
    };

const pts = (list: Vec2Mm[]) => list.map((p) => `${p.x},${p.z}`).join(" ");

function wallPoint(wall: WallDefinition, xMm: number): Vec2Mm {
  const w = wallLocalToWorld(getWallFrame(wall), { xMm, yMm: 0, zMm: 0 });
  return { x: w.x, z: w.z };
}

export function FloorPlanView({ projectId, room }: Props) {
  const selectedWallId = useEditorStore((s) => s.selectedWallId);
  const selectedOpeningId = useEditorStore((s) => s.selectedOpeningId);
  const selectWall = useEditorStore((s) => s.selectWall);
  const selectOpening = useEditorStore((s) => s.selectOpening);
  const selectedCabinetId = useEditorStore((s) => s.selectedCabinetId);
  const selectCabinet = useEditorStore((s) => s.selectCabinet);
  const cabinets = useEditorStore((s) => s.cabinets);

  const archMode = useWorkspaceUiStore((s) => s.architectureEditMode);
  const drawWall = useWorkspaceUiStore((s) => s.drawWall);
  const planGrid = useWorkspaceUiStore((s) => s.planGrid);
  const highlight = useWorkspaceUiStore((s) => s.architectureHighlight);

  const { architecture: stored, interactive, commit, saving, notice, error, setNotice } =
    useArchitectureEditing(projectId, room);

  const [preview, setPreviewState] = useState<RoomArchitecture | null>(null);
  const previewRef = useRef<RoomArchitecture | null>(null);
  const setPreview = useCallback((p: RoomArchitecture | null) => {
    previewRef.current = p;
    setPreviewState(p);
  }, []);
  // Pointer capture retargets the click that ends a drag to the <svg>;
  // swallow it so a drag never also clears the selection.
  const suppressClickRef = useRef(false);
  const [previewInvalid, setPreviewInvalid] = useState<string | null>(null);
  const [guides, setGuides] = useState<PlanSnapGuide[]>([]);
  const [hover, setHover] = useState<string | null>(null);
  const [pointerMm, setPointerMm] = useState<Vec2Mm | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [px, setPx] = useState({ w: 1, h: 1 });

  const architecture = preview ?? stored!;
  const drawing = interactive && drawWall.phase === "drawing";

  // ── View box (frozen to the STORED shape so drags don't re-fit) ─────
  const viewBox = useMemo(() => {
    const all = stored!.walls.flatMap((w) => [w.startMm, w.endMm]);
    if (all.length === 0) all.push({ x: 0, z: 0 }, { x: Number(room.width), z: Number(room.depth) });
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const p of all) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    }
    return {
      x: minX - PADDING_MM,
      z: minZ - PADDING_MM,
      w: Math.max(1000, maxX - minX) + PADDING_MM * 2,
      h: Math.max(1000, maxZ - minZ) + PADDING_MM * 2,
    };
  }, [stored, room.width, room.depth]);

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const r = entry!.contentRect;
      setPx({ w: Math.max(1, r.width), h: Math.max(1, r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // preserveAspectRatio="meet" → one user unit per px = the larger ratio.
  const mmPerPx = Math.max(viewBox.w / px.w, viewBox.h / px.h);

  const toWorld = useCallback((clientX: number, clientY: number): Vec2Mm | null => {
    const svg = svgRef.current;
    const ctm = svg?.getScreenCTM();
    if (!svg || !ctm) return null;
    const p = svg.createSVGPoint();
    p.x = clientX;
    p.y = clientY;
    const w = p.matrixTransform(ctm.inverse());
    return { x: w.x, z: w.y };
  }, []);

  const corners = useMemo(() => listCorners(architecture), [architecture]);
  const compiled = useMemo(() => compileArchitecture(architecture), [architecture]);
  const polygon = useMemo(() => extractFloorPolygon(architecture), [architecture]);
  const issues = useMemo(() => validateArchitecture(architecture), [architecture]);
  const issueWalls = useMemo(() => {
    const s = new Set(highlight);
    if (preview) {
      for (const i of issues) {
        if (i.code === "ROOM_WALLS_SELF_INTERSECT") (i.relatedWallIds ?? []).forEach((id) => s.add(id));
      }
    }
    return s;
  }, [highlight, issues, preview]);

  // ── Cabinet footprints (follow the previewed walls) ─────────────────
  const cabinetFootprints = useMemo(() => {
    const roomCabs = cabinets.filter((c) => c.roomId === room.id);
    const runs = buildCabinetRuns({ cabinets: roomCabs, walls: architecture.walls });
    const out: { id: string; name: string; isSelected: boolean; cornersWorld: Vec2Mm[] }[] = [];
    const placed = new Set<string>();
    for (const run of runs) {
      const frame = getWallFrame(run.wall);
      for (const it of run.items) {
        const w = Number(it.cabinet.width);
        const d = Number(it.cabinet.depth);
        placed.add(it.cabinetId);
        out.push({
          id: it.cabinetId,
          name: it.cabinet.name,
          isSelected: it.cabinetId === selectedCabinetId,
          cornersWorld: [
            [it.placement.offsetMm, 0],
            [it.placement.offsetMm + w, 0],
            [it.placement.offsetMm + w, d],
            [it.placement.offsetMm, d],
          ].map(([x, z]) => {
            const p = wallLocalToWorld(frame, { xMm: x!, yMm: 0, zMm: z! });
            return { x: p.x, z: p.z };
          }),
        });
      }
    }
    for (const c of roomCabs) {
      if (placed.has(c.id)) continue;
      out.push({
        id: c.id,
        name: c.name,
        isSelected: c.id === selectedCabinetId,
        cornersWorld: [
          { x: c.posX, z: c.posZ },
          { x: c.posX + Number(c.width), z: c.posZ },
          { x: c.posX + Number(c.width), z: c.posZ + Number(c.depth) },
          { x: c.posX, z: c.posZ + Number(c.depth) },
        ],
      });
    }
    return out;
  }, [cabinets, architecture, room.id, selectedCabinetId]);

  // ── Drag lifecycle ──────────────────────────────────────────────────
  const endDrag = useCallback(
    (commitIt: boolean) => {
      const drag = dragRef.current;
      const p = previewRef.current;
      dragRef.current = null;
      setGuides([]);
      setPreviewInvalid(null);
      setPreview(null);
      if (commitIt && drag?.moved && p) commit(p);
    },
    [commit, setPreview],
  );

  // Escape cancels an in-progress drag (before any commit).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dragRef.current) {
        e.preventDefault();
        endDrag(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [endDrag]);

  // A stored change from elsewhere (other view, server echo) mid-drag
  // would make the preview stale — drop it.
  useEffect(() => {
    if (!dragRef.current) setPreview(null);
  }, [stored, setPreview]);

  const snapOpts = (e: { shiftKey: boolean; altKey: boolean }) => ({
    endpointRadiusMm: SNAP_ENDPOINT_PX * mmPerPx,
    axisSnapMm: SNAP_AXIS_PX * mmPerPx,
    angleStepDeg: e.shiftKey ? 15 : null,
    free: e.altKey,
  });

  const beginDrag = (e: React.PointerEvent, drag: Drag) => {
    if (!interactive || drawing || e.button !== 0) return;
    e.stopPropagation();
    dragRef.current = drag;
    suppressClickRef.current = true;
    svgRef.current?.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const world = toWorld(e.clientX, e.clientY);
    if (!world) return;
    if (drawing) {
      const snap = snapPlanPoint(world, drawSnapContext(architecture, drawWall.chain), snapOpts(e));
      setPointerMm(snap.pointMm);
      setGuides(snap.guides);
      return;
    }
    const drag = dragRef.current;
    if (!drag) return;
    if (!drag.moved) {
      if (Math.hypot(e.clientX - drag.startClient.x, e.clientY - drag.startClient.z) < DRAG_THRESHOLD_PX) return;
      drag.moved = true;
    }
    let result: ArchitectureEditResult;
    if (drag.kind === "corner") {
      const base = listCorners(drag.base);
      const corner = base.find((c) => c.id === drag.cornerId)!;
      const anchors = corner.refs.map((r) => {
        const w = drag.base.walls.find((x) => x.id === r.wallId)!;
        return r.endpoint === "end" ? w.startMm : w.endMm;
      });
      const targets = base.filter((c) => c.id !== drag.cornerId).map((c) => c.pointMm);
      const raw = { x: Math.round(world.x), z: Math.round(world.z) };
      const snap = snapPlanPoint(raw, { anchors, targets }, snapOpts(e));
      setGuides(snap.guides);
      result = moveCorner(drag.base, drag.cornerId, snap.pointMm);
    } else if (drag.kind === "wall") {
      const delta = { x: world.x - drag.startMm.x, z: world.z - drag.startMm.z };
      const wall = drag.base.walls.find((w) => w.id === drag.wallId)!;
      const n = getWallFrame(wall).normal;
      const dist = Math.round(delta.x * n.x + delta.z * n.z);
      result = moveWallParallelByVector(drag.base, drag.wallId, { x: n.x * dist, z: n.z * dist });
    } else {
      const wall = drag.base.walls.find((w) => w.id === drag.wallId)!;
      const t = getWallFrame(wall).tangent;
      const along = (world.x - drag.startMm.x) * t.x + (world.z - drag.startMm.z) * t.z;
      const op = wall.openings.find((o) => o.id === drag.openingId)!;
      const len = getWallLengthMm(wall);
      const offsetMm = Math.round(Math.min(Math.max(0, drag.startOffset + along), Math.max(0, len - op.widthMm)));
      result = {
        ok: true,
        architecture: {
          ...drag.base,
          walls: drag.base.walls.map((w) =>
            w.id !== drag.wallId
              ? w
              : { ...w, openings: w.openings.map((o) => (o.id === drag.openingId ? { ...o, offsetMm } : o)) },
          ),
        },
      };
    }
    if (result.ok) {
      setPreview(result.architecture);
      setPreviewInvalid(null);
    } else {
      setPreviewInvalid(result.message); // keep last valid preview
    }
  };

  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (svgRef.current?.hasPointerCapture(e.pointerId)) svgRef.current.releasePointerCapture(e.pointerId);
    if (dragRef.current) endDrag(true);
    // The trailing click (if any) is dispatched in this same input task.
    if (suppressClickRef.current) setTimeout(() => { suppressClickRef.current = false; }, 0);
  };

  const onBackgroundClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (drawing) {
      const world = toWorld(e.clientX, e.clientY);
      if (!world) return;
      const snap = snapPlanPoint(world, drawSnapContext(architecture, drawWall.chain), snapOpts(e));
      addDrawPoint(projectId, room.id, snap.pointMm, SNAP_ENDPOINT_PX * mmPerPx);
      return;
    }
    if (archMode === "on" && e.target === e.currentTarget) selectWall(null);
  };

  useEffect(() => {
    if (!drawing) {
      setPointerMm(null);
      if (!dragRef.current) setGuides([]);
    }
  }, [drawing]);

  if (!stored) return null;

  const strokePx = (n: number) => n * mmPerPx;
  const chain = drawWall.chain;
  const closeHint =
    drawing && pointerMm && chain.points.length >= 3 && Math.hypot(pointerMm.x - chain.points[0]!.x, pointerMm.z - chain.points[0]!.z) <= SNAP_ENDPOINT_PX * mmPerPx;
  const topIssue = preview ? issues.find((i) => i.severity === "warning" && i.code.startsWith("ROOM_")) : null;

  return (
    <div className="w-full h-full relative bg-[#0f1114] select-none">
      <svg
        ref={svgRef}
        viewBox={`${viewBox.x} ${viewBox.z} ${viewBox.w} ${viewBox.h}`}
        preserveAspectRatio="xMidYMid meet"
        className="w-full h-full"
        style={{ cursor: drawing ? "crosshair" : undefined, touchAction: interactive ? "none" : undefined }}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => drawing && setPointerMm(null)}
        onClick={onBackgroundClick}
        role="img"
        aria-label="Room floor plan"
      >
        {planGrid && (
          <>
            <defs>
              <pattern id="plan-grid-minor" width={100} height={100} patternUnits="userSpaceOnUse">
                <path d="M 100 0 L 0 0 0 100" fill="none" stroke="#1a1d22" strokeWidth={strokePx(0.5)} />
              </pattern>
              <pattern id="plan-grid-major" width={1000} height={1000} patternUnits="userSpaceOnUse">
                {mmPerPx < 12 && <rect width={1000} height={1000} fill="url(#plan-grid-minor)" />}
                <path d="M 1000 0 L 0 0 0 1000" fill="none" stroke="#23272e" strokeWidth={strokePx(1)} />
              </pattern>
            </defs>
            <rect
              x={viewBox.x - viewBox.w}
              y={viewBox.z - viewBox.h}
              width={viewBox.w * 3}
              height={viewBox.h * 3}
              fill="url(#plan-grid-major)"
              style={{ pointerEvents: "none" }}
            />
          </>
        )}

        {polygon && <polygon points={pts(polygon.pointsMm)} fill="#141519" style={{ pointerEvents: "none" }} />}

        {/* Walls */}
        {compiled.map((cw) => {
          const wall = architecture.walls.find((w) => w.id === cw.wallId)!;
          const isSelected = wall.id === selectedWallId;
          const stroke = issueWalls.has(wall.id)
            ? WALL_STROKE_ISSUE
            : isSelected
              ? WALL_STROKE_SELECTED
              : hover === wall.id
                ? WALL_HOVER
                : WALL_STROKE;
          const canMove = interactive && !drawing && isSelected;
          return (
            <g key={wall.id}>
              {cw.frame.lengthMm > 0 &&
                cw.segments.map((seg, i) => {
                  const a = wallPoint(wall, seg.xStartMm);
                  const b = wallPoint(wall, seg.xEndMm);
                  return (
                    <line key={i} x1={a.x} y1={a.z} x2={b.x} y2={b.z} stroke={stroke} strokeWidth={wall.thicknessMm} strokeLinecap="butt" style={{ pointerEvents: "none" }} />
                  );
                })}
              {/* Wide invisible hit target: select (and move when selected). */}
              <line
                x1={wall.startMm.x}
                y1={wall.startMm.z}
                x2={wall.endMm.x}
                y2={wall.endMm.z}
                stroke="transparent"
                strokeWidth={Math.max(wall.thicknessMm, strokePx(14))}
                style={{ cursor: drawing ? "crosshair" : canMove ? "move" : "pointer", pointerEvents: drawing ? "none" : "stroke" }}
                onPointerEnter={() => setHover(wall.id)}
                onPointerLeave={() => setHover((h) => (h === wall.id ? null : h))}
                onPointerDown={(e) => {
                  if (drawing) return;
                  e.stopPropagation();
                  if (!isSelected) {
                    selectWall(wall.id);
                    return;
                  }
                  const world = toWorld(e.clientX, e.clientY);
                  if (world) beginDrag(e, { kind: "wall", wallId: wall.id, base: architecture, startMm: world, startClient: { x: e.clientX, z: e.clientY }, moved: false });
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <title>{`${wall.id} · ${Math.round(cw.frame.lengthMm)} mm`}</title>
              </line>

              {/* Opening markers — click to select; drag along the wall. */}
              {cw.openings.map((op) => {
                const a = wallPoint(wall, op.xStartMm);
                const b = wallPoint(wall, op.xEndMm);
                const sel = isSelected && op.openingId === selectedOpeningId;
                const opening = wall.openings.find((o) => o.id === op.openingId)!;
                return (
                  <g key={op.openingId}>
                    {sel && (
                      <line x1={a.x} y1={a.z} x2={b.x} y2={b.z} stroke="#ffffff" strokeWidth={Math.max(30, wall.thicknessMm * 0.6) + strokePx(4)} style={{ pointerEvents: "none" }} />
                    )}
                    <line
                      x1={a.x}
                      y1={a.z}
                      x2={b.x}
                      y2={b.z}
                      stroke={OPENING_COLOR[op.type]}
                      strokeWidth={Math.max(30, wall.thicknessMm * 0.6, strokePx(8))}
                      strokeLinecap="butt"
                      style={{ cursor: interactive && !drawing ? "ew-resize" : "pointer", pointerEvents: drawing ? "none" : "stroke" }}
                      onPointerDown={(e) => {
                        if (drawing) return;
                        e.stopPropagation();
                        selectOpening(wall.id, op.openingId);
                        const world = toWorld(e.clientX, e.clientY);
                        if (world)
                          beginDrag(e, {
                            kind: "opening",
                            wallId: wall.id,
                            openingId: op.openingId,
                            base: architecture,
                            startMm: world,
                            startOffset: opening.offsetMm,
                            startClient: { x: e.clientX, z: e.clientY },
                            moved: false,
                          });
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <title>{`${op.type} · ${opening.widthMm} mm`}</title>
                    </line>
                  </g>
                );
              })}

              {wall.openings
                .filter((op) => op.type === "door")
                .map((door) => {
                  const swing = getDoorSwingGeometry(wall, door);
                  return (
                    <g key={`${door.id}:swing`} stroke={OPENING_COLOR.door} fill="none" style={{ pointerEvents: "none" }}>
                      <path d={"M " + swing.arcPointsMm.map((p) => `${p.x},${p.z}`).join(" L ")} strokeWidth={20} />
                      <line x1={swing.hingeMm.x} y1={swing.hingeMm.z} x2={swing.leafEndMm.x} y2={swing.leafEndMm.z} strokeWidth={30} />
                    </g>
                  );
                })}
            </g>
          );
        })}

        {/* Cabinet footprints — wall-attached AND free. Click to select. */}
        {cabinetFootprints.map((fp) => (
          <polygon
            key={`cab:${fp.id}`}
            points={pts(fp.cornersWorld)}
            fill={fp.isSelected ? "rgba(200, 133, 42, 0.20)" : "rgba(100, 110, 130, 0.20)"}
            stroke={fp.isSelected ? "#c8852a" : "#4a5060"}
            strokeWidth={fp.isSelected ? 30 : 15}
            onClick={(e) => {
              e.stopPropagation();
              if (!drawing) selectCabinet(fp.id);
            }}
            style={{ cursor: "pointer", pointerEvents: drawing || dragRef.current ? "none" : undefined }}
          >
            <title>{fp.name}</title>
          </polygon>
        ))}

        {/* Dimensions — outside each wall, along its direction, upright. */}
        {architecture.walls.map((wall) => {
          const f = getWallFrame(wall);
          if (f.lengthMm === 0) return null;
          const off = wall.thicknessMm + strokePx(16);
          const mid = { x: (wall.startMm.x + wall.endMm.x) / 2 - f.normal.x * off, z: (wall.startMm.z + wall.endMm.z) / 2 - f.normal.z * off };
          let deg = (f.angleRad * 180) / Math.PI;
          if (deg > 90 || deg < -90) deg += 180;
          const active = wall.id === selectedWallId || !!preview;
          return (
            <text
              key={`dim:${wall.id}`}
              x={mid.x}
              y={mid.z}
              fill={wall.id === selectedWallId ? WALL_STROKE_SELECTED : DIM_COLOR}
              fontSize={strokePx(active ? 12 : 11)}
              fontWeight={wall.id === selectedWallId ? 600 : 400}
              textAnchor="middle"
              dominantBaseline="middle"
              transform={`rotate(${deg} ${mid.x} ${mid.z})`}
              style={{ pointerEvents: "none", fontFamily: "ui-monospace, monospace" }}
            >
              {Math.round(f.lengthMm)}
            </text>
          );
        })}

        {/* Snap guides */}
        {guides.map((g, i) =>
          g.kind === "endpoint" ? (
            <circle key={i} cx={g.atMm.x} cy={g.atMm.z} r={strokePx(10)} fill="none" stroke="#6ab5c8" strokeWidth={strokePx(1.5)} style={{ pointerEvents: "none" }} />
          ) : g.kind === "axis" ? (
            <line
              key={i}
              x1={g.axis === "x" ? g.throughMm.x : viewBox.x}
              y1={g.axis === "x" ? viewBox.z : g.throughMm.z}
              x2={g.axis === "x" ? g.throughMm.x : viewBox.x + viewBox.w}
              y2={g.axis === "x" ? viewBox.z + viewBox.h : g.throughMm.z}
              stroke="#6ab5c8"
              strokeWidth={strokePx(1)}
              strokeDasharray={`${strokePx(4)} ${strokePx(4)}`}
              style={{ pointerEvents: "none" }}
            />
          ) : null,
        )}

        {/* Corner handles (architecture mode, design roles only). */}
        {interactive && !drawing &&
          corners.map((c) => {
            const active = hover === c.id || dragRef.current?.kind === "corner" && dragRef.current.cornerId === c.id;
            return (
              <circle
                key={c.id}
                cx={c.pointMm.x}
                cy={c.pointMm.z}
                r={strokePx(active ? HANDLE_PX + 2 : HANDLE_PX)}
                fill={c.connected ? (active ? "#c8852a" : "#1a1e26") : "#3a1e1e"}
                stroke={c.connected ? "#c8852a" : "#d05050"}
                strokeWidth={strokePx(2)}
                style={{ cursor: "grab" }}
                onPointerEnter={() => setHover(c.id)}
                onPointerLeave={() => setHover((h) => (h === c.id ? null : h))}
                onPointerDown={(e) => beginDrag(e, { kind: "corner", cornerId: c.id, base: architecture, startClient: { x: e.clientX, z: e.clientY }, moved: false })}
                onClick={(e) => e.stopPropagation()}
              >
                <title>{c.connected ? "Drag corner" : "Open endpoint — not connected to another wall"}</title>
              </circle>
            );
          })}

        {/* Draw chain preview */}
        {drawing && chain.points.length > 0 && (
          <g style={{ pointerEvents: "none" }}>
            <polyline points={pts(chain.points)} fill="none" stroke="#c8852a" strokeWidth={strokePx(3)} />
            {pointerMm && (
              <line
                x1={chain.points[chain.points.length - 1]!.x}
                y1={chain.points[chain.points.length - 1]!.z}
                x2={closeHint ? chain.points[0]!.x : pointerMm.x}
                y2={closeHint ? chain.points[0]!.z : pointerMm.z}
                stroke="#c8852a"
                strokeWidth={strokePx(2)}
                strokeDasharray={`${strokePx(6)} ${strokePx(4)}`}
              />
            )}
            {chain.points.map((p, i) => (
              <circle key={i} cx={p.x} cy={p.z} r={strokePx(i === 0 ? 7 : 4)} fill={i === 0 && closeHint ? "#c8852a" : "#111214"} stroke="#c8852a" strokeWidth={strokePx(2)} />
            ))}
            {pointerMm && chain.points.length > 0 && (
              <text
                x={pointerMm.x + strokePx(12)}
                y={pointerMm.z - strokePx(12)}
                fill="#c8852a"
                fontSize={strokePx(12)}
                style={{ fontFamily: "ui-monospace, monospace" }}
              >
                {Math.round(Math.hypot(pointerMm.x - chain.points[chain.points.length - 1]!.x, pointerMm.z - chain.points[chain.points.length - 1]!.z))}
              </text>
            )}
          </g>
        )}
        {drawing && pointerMm && chain.points.length === 0 && (
          <circle cx={pointerMm.x} cy={pointerMm.z} r={strokePx(4)} fill="#c8852a" style={{ pointerEvents: "none" }} />
        )}
      </svg>

      {/* Status / hints overlay */}
      {archMode === "on" && (
        <div className="absolute left-3 bottom-3 right-3 md:right-auto md:max-w-md flex flex-col gap-1.5 pointer-events-none">
          {(previewInvalid || notice || error) && (
            <p role="status" className="text-[11px] rounded-md px-2 py-1.5" style={{ background: "rgba(220,60,60,0.12)", border: "1px solid #6a2828", color: "#e07070" }}>
              {previewInvalid ?? error ?? notice}
              {notice && !previewInvalid && !error && (
                <button type="button" className="ml-2 underline pointer-events-auto" onClick={() => setNotice(null)}>
                  Dismiss
                </button>
              )}
            </p>
          )}
          {topIssue && (
            <p className="text-[11px] rounded-md px-2 py-1.5" style={{ background: "rgba(200,133,42,0.12)", border: "1px solid #6a5828", color: "#c8852a" }}>
              ⚠ {topIssue.message}
            </p>
          )}
          <p className="text-[10px] text-gray-500 rounded-md px-2 py-1" style={{ background: "rgba(15,17,20,0.85)" }}>
            {!interactive
              ? "View only — your role can inspect but not edit the room shape."
              : drawing
                ? "Click to add points · click the first point to close · Enter to finish · Esc to cancel · Shift 15° · Alt free"
                : "Drag corners · select a wall, then drag it to move · drag openings along walls · Shift 15° · Alt free · Esc cancels"}
            {saving && <span className="ml-2 text-gray-400">saving…</span>}
          </p>
        </div>
      )}
    </div>
  );
}
