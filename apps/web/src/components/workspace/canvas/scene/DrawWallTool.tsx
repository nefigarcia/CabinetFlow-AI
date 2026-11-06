"use client";

import { useCallback, useMemo, useState } from "react";
import * as THREE from "three";
import { Line } from "@react-three/drei";
import type { ThreeEvent } from "@react-three/fiber";
import {
  getRoomArchitecture,
  metersToMm,
  mmToMeters,
  snapPlanPoint,
  type Room,
  type Vec2Mm,
} from "@woodcraft/shared";
import { useWorkspaceUiStore } from "../../state/use-workspace-ui";
import { addDrawPoint, drawSnapContext } from "../../architecture/draw-actions";
import { useArchitectureEditing } from "../../architecture/useArchitectureEditing";

// Draw-wall tool on the 3D floor — the same connected-chain behaviour as
// the 2D plan (shared `addDrawChainPoint` state machine + one commit
// path). An invisible floor plane swallows clicks only while drawing, so
// it never steals cabinet / scene-asset selection otherwise.
//
// Precision drawing is best in the 2D Plan; this keeps parity for users
// who stay in 3D. Snap radii are fixed in mm here (no screen scale).

const CLICK_PLANE_SIZE_M = 60;
const PREVIEW_COLOR = "#c8852a";
const PREVIEW_Y_M = 0.006;
const SNAP_ENDPOINT_MM = 150;
const SNAP_AXIS_MM = 100;

interface Props {
  projectId: string;
  room: Room | undefined;
}

export function DrawWallTool({ projectId, room }: Props) {
  const drawWall = useWorkspaceUiStore((s) => s.drawWall);
  const { interactive } = useArchitectureEditing(projectId, room);
  const active = interactive && drawWall.phase === "drawing" && !!room;
  const [pointerMm, setPointerMm] = useState<Vec2Mm | null>(null);

  const snap = useCallback(
    (raw: Vec2Mm, e: { shiftKey: boolean; altKey: boolean }) => {
      if (!room) return raw;
      const arch = getRoomArchitecture(room);
      return snapPlanPoint(raw, drawSnapContext(arch, drawWall.chain), {
        endpointRadiusMm: SNAP_ENDPOINT_MM,
        axisSnapMm: SNAP_AXIS_MM,
        angleStepDeg: e.shiftKey ? 15 : null,
        free: e.altKey,
      }).pointMm;
    },
    [room, drawWall.chain],
  );

  const handleClick = useCallback(
    (e: ThreeEvent<MouseEvent>) => {
      if (!active || !room) return;
      e.stopPropagation();
      const raw = { x: Math.round(metersToMm(e.point.x)), z: Math.round(metersToMm(e.point.z)) };
      addDrawPoint(projectId, room.id, snap(raw, e.nativeEvent), SNAP_ENDPOINT_MM);
    },
    [active, room, projectId, snap],
  );

  const handlePointerMove = useCallback(
    (e: ThreeEvent<PointerEvent>) => {
      if (!active) return;
      setPointerMm(snap({ x: metersToMm(e.point.x), z: metersToMm(e.point.z) }, e.nativeEvent));
    },
    [active, snap],
  );

  const chainPoints = useMemo(() => {
    const p = drawWall.chain.points.map(
      (q) => new THREE.Vector3(mmToMeters(q.x), PREVIEW_Y_M, mmToMeters(q.z)),
    );
    return p.length >= 2 ? p : null;
  }, [drawWall.chain.points]);

  const rubberBand = useMemo(() => {
    const pts = drawWall.chain.points;
    if (!pointerMm || pts.length === 0) return null;
    const last = pts[pts.length - 1]!;
    return [
      new THREE.Vector3(mmToMeters(last.x), PREVIEW_Y_M, mmToMeters(last.z)),
      new THREE.Vector3(mmToMeters(pointerMm.x), PREVIEW_Y_M, mmToMeters(pointerMm.z)),
    ];
  }, [drawWall.chain.points, pointerMm]);

  if (!active) return null;

  return (
    <group>
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, 0.005, 0]}
        onClick={handleClick}
        onPointerMove={handlePointerMove}
        visible={false}
      >
        <planeGeometry args={[CLICK_PLANE_SIZE_M, CLICK_PLANE_SIZE_M]} />
        <meshBasicMaterial transparent opacity={0} />
      </mesh>
      {chainPoints && <Line points={chainPoints} color={PREVIEW_COLOR} lineWidth={2} />}
      {rubberBand && <Line points={rubberBand} color={PREVIEW_COLOR} lineWidth={1.5} dashed />}
    </group>
  );
}
