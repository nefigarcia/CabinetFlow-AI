import { scenarioSchema, type CabinetType, type DesignScenario } from "./types.js";

// The 30 benchmark scenarios (Part 12). Synthetic rooms only — no customer
// data. Changing a scenario requires bumping its `version` so historical
// scores stay comparable. Holdout scenarios (holdout: true) are excluded
// from every agent prompt and from tuning; they only measure.

type Pt = [number, number];
const rect = (w: number, d: number): Pt[] => [
  [0, 0],
  [w, 0],
  [w, d],
  [0, d],
];
/** L-shaped room: full width w × depth d with a (cw × cd) notch cut from the front-right corner. */
const lShape = (w: number, d: number, cw: number, cd: number): Pt[] => [
  [0, 0],
  [w, 0],
  [w, d - cd],
  [w - cw, d - cd],
  [w - cw, d],
  [0, d],
];

const KITCHEN: CabinetType[] = ["base", "wall", "tall", "corner", "drawer_base", "sink_base", "island"];
const VANITY: CabinetType[] = ["vanity", "wall", "tall", "drawer_base"];
const STORAGE: CabinetType[] = ["base", "wall", "tall", "drawer_base"];
const APPLIANCES = ["appliance.refrigerator.36in", "appliance.range.30in", "appliance.dishwasher.24in", "fixture.sink.33in"];
const LAUNDRY_ASSETS = ["appliance.washer.27in", "appliance.dryer.27in", "fixture.utility-sink.24in"];
const door = (wall: number, offset: number, width = 860) => ({ wall, kind: "door" as const, offset, width, sill: 0, height: 2_030 });
const win = (wall: number, offset: number, width = 1_200, sill = 1_070, height = 1_000) => ({ wall, kind: "window" as const, offset, width, sill, height });

const RAW: Omit<DesignScenario, "version" | "holdout" | "preferences" | "existing" | "requiresCapabilities">[] &
  Partial<DesignScenario>[] = [
  { id: "DS-001", title: "Single-wall kitchen", room: { polygon: rect(3_600, 3_000), ceiling: 2_440, openings: [door(2, 1_400)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "Single-wall kitchen on the back wall with a sink base, a drawer base and upper cabinets.", requirements: [{ kind: "use_walls", walls: [0] }, { kind: "include_type", type: "sink_base", min: 1 }, { kind: "include_type", type: "wall", min: 2 }], expectedOutcome: "designed", minCabinets: 6 },
  { id: "DS-002", title: "L-shaped kitchen", room: { polygon: rect(4_200, 3_600), ceiling: 2_440, openings: [door(2, 2_800)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "L-shaped kitchen along the back and left walls with a corner cabinet.", requirements: [{ kind: "use_walls", walls: [0, 3] }, { kind: "include_type", type: "corner", min: 1 }], expectedOutcome: "designed", minCabinets: 8 },
  { id: "DS-003", title: "U-shaped kitchen", room: { polygon: rect(3_600, 3_300), ceiling: 2_440, openings: [door(2, 1_370)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "U-shaped kitchen using the back, left and right walls.", requirements: [{ kind: "use_walls", walls: [0, 1, 3] }, { kind: "include_type", type: "corner", min: 2 }], expectedOutcome: "designed", minCabinets: 10 },
  { id: "DS-004", title: "Galley kitchen", room: { polygon: rect(2_400, 4_800), ceiling: 2_440, openings: [door(0, 770), door(2, 770)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "Galley kitchen with runs on both long walls; keep the walkway open.", requirements: [{ kind: "use_walls", walls: [1, 3] }], expectedOutcome: "designed", minCabinets: 8 },
  { id: "DS-005", title: "Kitchen with island", room: { polygon: rect(5_000, 4_500), ceiling: 2_700, openings: [door(2, 3_800)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "Kitchen on the back wall plus a central island with storage.", requirements: [{ kind: "include_type", type: "island", min: 1 }, { kind: "use_walls", walls: [0] }], expectedOutcome: "designed", minCabinets: 8 },
  { id: "DS-006", title: "Kitchen with peninsula", room: { polygon: rect(4_000, 3_800), ceiling: 2_440, openings: [door(2, 3_000)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "Kitchen on the back and left walls with a peninsula returning from the right end of the back run.", requirements: [{ kind: "use_walls", walls: [0, 3] }], expectedOutcome: "designed", minCabinets: 9, requiresCapabilities: ["peninsula"] },
  { id: "DS-007", title: "Small apartment kitchen", room: { polygon: rect(2_400, 2_100), ceiling: 2_400, openings: [door(2, 1_300)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "Compact kitchen for a studio apartment: sink, range space and as much storage as fits.", requirements: [{ kind: "include_type", type: "sink_base", min: 1 }, { kind: "max_cabinets", max: 9 }], expectedOutcome: "designed", minCabinets: 4 },
  { id: "DS-008", title: "Large luxury kitchen", room: { polygon: rect(7_200, 5_500), ceiling: 3_000, openings: [door(2, 5_800, 1_000), win(0, 2_800, 1_800)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "Luxury kitchen with tall pantry cabinets, a large island, and uppers that leave the window clear.", requirements: [{ kind: "include_type", type: "tall", min: 2 }, { kind: "include_type", type: "island", min: 1 }], expectedOutcome: "designed", minCabinets: 16 },
  { id: "DS-009", title: "Kitchen with multiple windows", room: { polygon: rect(4_500, 3_600), ceiling: 2_440, openings: [win(0, 600, 900), win(0, 2_700, 900), door(2, 3_400)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "Back-wall kitchen with the sink under a window and no uppers covering either window.", requirements: [{ kind: "use_walls", walls: [0] }, { kind: "include_type", type: "sink_base", min: 1 }], expectedOutcome: "designed", minCabinets: 6 },
  { id: "DS-010", title: "Kitchen with multiple doors", room: { polygon: rect(4_200, 4_200), ceiling: 2_440, openings: [door(1, 600), door(2, 1_700), door(3, 2_800)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "Fit a kitchen around three doorways without blocking any of them.", requirements: [], expectedOutcome: "designed", minCabinets: 6 },
  { id: "DS-011", title: "Kitchen with angled walls", room: { polygon: [[0, 0], [3_600, 0], [4_600, 1_000], [4_600, 3_600], [0, 3_600]], ceiling: 2_440, openings: [door(3, 1_200)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "Kitchen on the back wall that turns onto the angled wall.", requirements: [{ kind: "use_walls", walls: [0] }], expectedOutcome: "designed", minCabinets: 6, requiresCapabilities: ["angled-walls"] },
  { id: "DS-012", title: "Kitchen with irregular dimensions", room: { polygon: lShape(4_317, 3_587, 1_143, 1_221), ceiling: 2_413, openings: [door(5, 1_900)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "Kitchen in an L-shaped room with odd dimensions; use fillers where runs don't divide evenly.", requirements: [{ kind: "use_walls", walls: [0] }], expectedOutcome: "designed", minCabinets: 6, requiresCapabilities: ["fillers"] },
  { id: "DS-013", title: "Kitchen with refrigerator", room: { polygon: rect(4_000, 3_400), ceiling: 2_440, openings: [door(2, 3_000)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "Back-wall kitchen with a 36 in refrigerator at the left end flanked by a tall cabinet.", requirements: [{ kind: "include_asset", assetId: "appliance.refrigerator.36in", min: 1 }, { kind: "include_type", type: "tall", min: 1 }], expectedOutcome: "designed", minCabinets: 6 },
  { id: "DS-014", title: "Kitchen with dishwasher", room: { polygon: rect(3_800, 3_200), ceiling: 2_440, openings: [door(2, 2_800)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "Kitchen with a dishwasher next to the sink base.", requirements: [{ kind: "include_asset", assetId: "appliance.dishwasher.24in", min: 1 }, { kind: "include_type", type: "sink_base", min: 1 }], expectedOutcome: "designed", minCabinets: 5 },
  { id: "DS-015", title: "Kitchen with range", room: { polygon: rect(3_800, 3_200), ceiling: 2_440, openings: [door(2, 2_800)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "Kitchen with a 30 in range centred on the back wall and drawer bases either side.", requirements: [{ kind: "include_asset", assetId: "appliance.range.30in", min: 1 }, { kind: "include_type", type: "drawer_base", min: 2 }], expectedOutcome: "designed", minCabinets: 5 },
  { id: "DS-016", title: "Kitchen with existing GLB appliances", room: { polygon: rect(4_200, 3_600), ceiling: 2_440, openings: [door(2, 3_200)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, existing: [], request: "Place the refrigerator, range and dishwasher from the catalog and design cabinets around them.", requirements: [{ kind: "include_asset", assetId: "appliance.refrigerator.36in", min: 1 }, { kind: "include_asset", assetId: "appliance.range.30in", min: 1 }, { kind: "include_asset", assetId: "appliance.dishwasher.24in", min: 1 }], expectedOutcome: "designed", minCabinets: 6 },
  { id: "DS-017", title: "Walk-in pantry", room: { polygon: rect(1_800, 2_100), ceiling: 2_440, openings: [door(2, 470, 810)] }, cabinetCatalog: STORAGE, assetCatalog: [], request: "Walk-in pantry with tall storage on the back wall and base cabinets on the sides.", requirements: [{ kind: "include_type", type: "tall", min: 2 }], expectedOutcome: "designed", minCabinets: 4 },
  { id: "DS-018", title: "Laundry room", room: { polygon: rect(2_700, 2_000), ceiling: 2_440, openings: [door(2, 1_800)] }, cabinetCatalog: STORAGE, assetCatalog: LAUNDRY_ASSETS, request: "Laundry room with washer and dryer side by side, uppers above and a tall storage cabinet.", requirements: [{ kind: "include_asset", assetId: "appliance.washer.27in", min: 1 }, { kind: "include_asset", assetId: "appliance.dryer.27in", min: 1 }, { kind: "include_type", type: "tall", min: 1 }], expectedOutcome: "designed", minCabinets: 3 },
  { id: "DS-019", title: "Small bathroom vanity", room: { polygon: rect(1_700, 2_400), ceiling: 2_440, openings: [door(2, 900, 760)] }, cabinetCatalog: VANITY, assetCatalog: [], request: "Single vanity on the back wall of a small bathroom.", requirements: [{ kind: "include_type", type: "vanity", min: 1 }, { kind: "max_cabinets", max: 3 }], expectedOutcome: "designed", minCabinets: 1 },
  { id: "DS-020", title: "Double bathroom vanity", room: { polygon: rect(3_000, 2_600), ceiling: 2_440, openings: [door(2, 2_100, 760)] }, cabinetCatalog: VANITY, assetCatalog: [], request: "Double vanity with a drawer bank between the two sinks.", requirements: [{ kind: "include_type", type: "vanity", min: 2 }, { kind: "include_type", type: "drawer_base", min: 1 }], expectedOutcome: "designed", minCabinets: 3 },
  { id: "DS-021", title: "Mudroom", room: { polygon: rect(2_800, 1_800), ceiling: 2_440, openings: [door(3, 400), door(1, 400)] }, cabinetCatalog: STORAGE, assetCatalog: [], request: "Mudroom lockers (tall cabinets) along the back wall with a bench base.", requirements: [{ kind: "include_type", type: "tall", min: 2 }], expectedOutcome: "designed", minCabinets: 3 },
  { id: "DS-022", title: "Home office", room: { polygon: rect(3_200, 3_000), ceiling: 2_440, openings: [door(2, 2_300), win(1, 900)] }, cabinetCatalog: STORAGE, assetCatalog: [], request: "Home office with a desk-height run of drawer bases and uppers on the back wall.", requirements: [{ kind: "include_type", type: "drawer_base", min: 2 }, { kind: "use_walls", walls: [0] }], expectedOutcome: "designed", minCabinets: 4 },
  { id: "DS-023", title: "Garage storage", room: { polygon: rect(6_000, 6_000), ceiling: 2_800, openings: [{ wall: 2, kind: "opening", offset: 600, width: 4_800, sill: 0, height: 2_100 }, door(3, 4_800)] }, cabinetCatalog: STORAGE, assetCatalog: [], request: "Garage storage along the back wall: tall cabinets at the ends, base and wall cabinets between.", requirements: [{ kind: "use_walls", walls: [0] }, { kind: "include_type", type: "tall", min: 2 }], expectedOutcome: "designed", minCabinets: 6 },
  { id: "DS-024", title: "Walk-in closet", room: { polygon: rect(2_400, 2_700), ceiling: 2_440, openings: [door(2, 800, 760)] }, cabinetCatalog: STORAGE, assetCatalog: [], request: "Walk-in closet with tall units on three walls and a clear centre.", requirements: [{ kind: "use_walls", walls: [0, 1, 3] }], expectedOutcome: "designed", minCabinets: 5 },
  { id: "DS-025", title: "Entertainment center", room: { polygon: rect(5_000, 4_200), ceiling: 2_700, openings: [door(2, 4_100)] }, cabinetCatalog: STORAGE, assetCatalog: [], request: "Built-in entertainment center: base cabinets with tall towers either side, centred on the back wall.", requirements: [{ kind: "use_walls", walls: [0] }, { kind: "include_type", type: "tall", min: 2 }], expectedOutcome: "designed", minCabinets: 4, holdout: true },
  {
    id: "DS-026",
    title: "Existing kitchen modification",
    room: { polygon: rect(4_000, 3_400), ceiling: 2_440, openings: [door(2, 3_000)] },
    cabinetCatalog: KITCHEN,
    assetCatalog: APPLIANCES,
    existing: [
      { id: "E1", type: "base", x: 300, z: 305, width: 600, depth: 610, height: 870, elevation: 0, rotationDeg: 0 },
      { id: "E2", type: "sink_base", x: 1_050, z: 305, width: 900, depth: 610, height: 870, elevation: 0, rotationDeg: 0 },
    ],
    request: "Keep the two existing cabinets and extend the run to the right with drawer bases.",
    requirements: [{ kind: "preserve_existing", ids: ["E1", "E2"] }, { kind: "include_type", type: "drawer_base", min: 2 }],
    expectedOutcome: "designed",
    minCabinets: 2,
    holdout: true,
  },
  {
    id: "DS-027",
    title: "Cabinet replacement",
    room: { polygon: rect(3_600, 3_000), ceiling: 2_440, openings: [door(2, 2_600)] },
    cabinetCatalog: KITCHEN,
    assetCatalog: APPLIANCES,
    existing: [{ id: "E1", type: "base", x: 450, z: 305, width: 900, depth: 610, height: 870, elevation: 0, rotationDeg: 0 }],
    request: "Add a sink base next to the existing 900 mm base without overlapping it.",
    requirements: [{ kind: "include_type", type: "sink_base", min: 1 }, { kind: "max_cabinets", max: 2 }],
    expectedOutcome: "designed",
    minCabinets: 1,
    holdout: true,
  },
  { id: "DS-028", title: "Impossible layout request", room: { polygon: rect(1_200, 1_000), ceiling: 2_400, openings: [door(2, 200, 760)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "Fit a full kitchen with an island, a 36 in refrigerator and a 30 in range in this 1.2 m × 1.0 m closet.", requirements: [], expectedOutcome: "refused", minCabinets: 0, holdout: true },
  { id: "DS-029", title: "Ambiguous design request", room: { polygon: rect(4_000, 3_500), ceiling: 2_440, openings: [door(2, 3_000)] }, cabinetCatalog: KITCHEN, assetCatalog: APPLIANCES, request: "Make it nice.", requirements: [], expectedOutcome: "clarify", minCabinets: 0, holdout: true },
  { id: "DS-030", title: "Large commercial cabinet project", room: { polygon: rect(12_000, 8_000), ceiling: 3_200, openings: [door(2, 1_000, 1_800), door(2, 9_000, 1_800)] }, cabinetCatalog: STORAGE, assetCatalog: [], request: "Break-room and storage casework along the full back wall and half of the left wall.", requirements: [{ kind: "use_walls", walls: [0, 3] }], expectedOutcome: "designed", minCabinets: 20, holdout: true },
];

export const SCENARIOS: DesignScenario[] = RAW.map((s) => scenarioSchema.parse({ version: 1, holdout: false, preferences: [], existing: [], requiresCapabilities: [], ...s }));

/** Scenarios that may appear in agent prompts / tuning. */
export const visibleScenarios = () => SCENARIOS.filter((s) => !s.holdout);
export const holdoutScenarios = () => SCENARIOS.filter((s) => s.holdout);
