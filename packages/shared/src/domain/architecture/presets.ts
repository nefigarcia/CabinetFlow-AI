import type { Vec2Mm, WallDefinition } from "./types";
import { LEGACY_WALL_IDS } from "./legacy-adapter";

// Room-shape presets — GENERATORS for ordinary editable walls. A preset is
// never persisted as a "shape type": the result is a plain wall list,
// counter-clockwise, sized from the room's existing width × depth.
//
//   rectangle  (0,0)→(W,0)→(W,D)→(0,D) — reuses the legacy wall ids so
//              existing wall references keep pointing at the same sides
//   l-shape    rectangle minus the far (+X,+Z) quadrant (½W × ½D notch)
//   u-shape    rectangle with a centred notch in the +Z side
//              (⅓W wide, ½D deep)

export type RoomShapePreset = "rectangle" | "l-shape" | "u-shape";

export const ROOM_SHAPE_PRESETS: ReadonlyArray<{ id: RoomShapePreset; label: string }> = [
  { id: "rectangle", label: "Rectangle" },
  { id: "l-shape", label: "L-shape" },
  { id: "u-shape", label: "U-shape" },
];

export interface RoomShapeSize {
  widthMm: number;
  depthMm: number;
  heightMm: number;
  thicknessMm: number;
}

export function roomShapePresetPoints(preset: RoomShapePreset, size: Pick<RoomShapeSize, "widthMm" | "depthMm">): Vec2Mm[] {
  const W = size.widthMm;
  const D = size.depthMm;
  switch (preset) {
    case "rectangle":
      return [{ x: 0, z: 0 }, { x: W, z: 0 }, { x: W, z: D }, { x: 0, z: D }];
    case "l-shape":
      return [
        { x: 0, z: 0 },
        { x: W, z: 0 },
        { x: W, z: D / 2 },
        { x: W / 2, z: D / 2 },
        { x: W / 2, z: D },
        { x: 0, z: D },
      ];
    case "u-shape": {
      const a = W / 3;
      const b = D / 2;
      return [
        { x: 0, z: 0 },
        { x: W, z: 0 },
        { x: W, z: D },
        { x: W - a, z: D },
        { x: W - a, z: D - b },
        { x: a, z: D - b },
        { x: a, z: D },
        { x: 0, z: D },
      ];
    }
  }
}

/** Generates the preset's closed CCW wall list. `reservedIds` are never
 *  used for generated (non-rectangle) walls so a new wall can't inherit a
 *  removed wall's id. */
export function generateRoomShapePreset(
  preset: RoomShapePreset,
  size: RoomShapeSize,
  reservedIds: Iterable<string> = [],
): WallDefinition[] {
  const pts = roomShapePresetPoints(preset, size);
  const legacy = [LEGACY_WALL_IDS.south, LEGACY_WALL_IDS.east, LEGACY_WALL_IDS.north, LEGACY_WALL_IDS.west];
  const taken = new Set(reservedIds);
  let n = 1;
  const nextId = () => {
    while (taken.has(`wall:custom:${n}`)) n++;
    const id = `wall:custom:${n}`;
    taken.add(id);
    return id;
  };
  return pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    return {
      id: preset === "rectangle" ? legacy[i]! : nextId(),
      startMm: { x: p.x, z: p.z },
      endMm: { x: q.x, z: q.z },
      heightMm: size.heightMm,
      thicknessMm: size.thicknessMm,
      openings: [],
    };
  });
}
