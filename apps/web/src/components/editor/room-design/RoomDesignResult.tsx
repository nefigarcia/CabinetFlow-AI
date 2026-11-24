"use client";

import { useMemo, useState } from "react";
import {
  footprintOutline,
  getDoorSwingGeometry,
  getWallFrame,
  removePlanItems,
  resolveRoomDesignPlan,
  wallLocalToWorld,
  type PlannerIssue,
  type PlanningAssetEntry,
  type RoomDesignPlan,
  type RoomDesignResolution,
  type RoomPlanningContext,
  type Vec2Mm,
} from "@woodcraft/shared";

// Room Design preview — nothing here is persisted. The plan is re-resolved
// with the SAME shared deterministic planner the server uses, so removing
// an item updates the preview instantly; Apply re-validates on the server.

export interface RoomDesignResponse {
  mode: "room_design";
  plan: RoomDesignPlan;
  resolution: RoomDesignResolution;
  context: RoomPlanningContext;
  catalog: PlanningAssetEntry[];
}

export interface ApplyRoomDesignResult {
  cabinets: unknown[];
  sceneAssets: unknown[];
  partsPending: number;
}

export type RoomDesignApplyState =
  | { status: "idle" }
  | { status: "applying" }
  | { status: "applied"; cabinets: number; sceneAssets: number; partsPending: number }
  | { status: "error"; message: string; issues?: string[] };

const ACCENT = "#c8852a";
const CAB_COLOR = "#c8852a";
const ASSET_COLOR = "#22d3ee";
const EXISTING_COLOR = "#4b5563";
const ERROR_COLOR = "#f87171";
const WARN_COLOR = "#fbbf24";

function pts(list: readonly Vec2Mm[]): string {
  return list.map((p) => `${p.x},${p.z}`).join(" ");
}

function mm2ft(mm: number): string {
  const inches = mm / 25.4;
  const ft = Math.floor(inches / 12);
  const rem = Math.round(inches - ft * 12);
  return rem === 12 ? `${ft + 1}'` : `${ft}'${rem ? ` ${rem}"` : ""}`;
}

function PlanPreview({
  context,
  resolution,
  highlight,
}: {
  context: RoomPlanningContext;
  resolution: RoomDesignResolution;
  highlight: Set<string>;
}) {
  const { minX, minZ, maxX, maxZ } = context.room.boundsMm;
  const pad = Math.max(300, Math.max(maxX - minX, maxZ - minZ) * 0.06);
  const vb = { x: minX - pad, z: minZ - pad, w: maxX - minX + 2 * pad, h: maxZ - minZ + 2 * pad };
  const stroke = vb.w / 220;

  return (
    <svg
      viewBox={`${vb.x} ${vb.z} ${vb.w} ${vb.h}`}
      className="w-full rounded-lg"
      style={{ background: "#07090b", maxHeight: 260 }}
      role="img"
      aria-label="Proposed room layout, top view"
    >
      <polygon points={pts(context.room.floorPolygonMm)} fill="#14171c" stroke="none" />

      {context.architecture.walls.map((wall) => {
        const frame = getWallFrame(wall);
        return (
          <g key={wall.id}>
            <line
              x1={wall.startMm.x}
              y1={wall.startMm.z}
              x2={wall.endMm.x}
              y2={wall.endMm.z}
              stroke="#6b6b6b"
              strokeWidth={Math.max(stroke * 2, wall.thicknessMm)}
              strokeLinecap="square"
            />
            {wall.openings.map((o) => {
              const a = wallLocalToWorld(frame, { xMm: o.offsetMm, yMm: 0, zMm: 0 });
              const b = wallLocalToWorld(frame, { xMm: o.offsetMm + o.widthMm, yMm: 0, zMm: 0 });
              const color = o.type === "door" ? "#c8852a" : o.type === "window" ? "#6ab5c8" : "#9a9288";
              const swing = o.type === "door" ? getDoorSwingGeometry(wall, o) : null;
              return (
                <g key={o.id}>
                  <line x1={a.x} y1={a.z} x2={b.x} y2={b.z} stroke={color} strokeWidth={stroke * 3} />
                  {swing && (
                    <polyline
                      points={pts([swing.hingeMm, ...swing.arcPointsMm])}
                      fill="none"
                      stroke={color}
                      strokeWidth={stroke * 0.8}
                      strokeDasharray={`${stroke * 3} ${stroke * 2}`}
                    />
                  )}
                </g>
              );
            })}
          </g>
        );
      })}

      {context.existing.cabinets.map((c) => (
        <polygon key={c.id} points={pts(footprintOutline(c.footprint))} fill={`${EXISTING_COLOR}55`} stroke={EXISTING_COLOR} strokeWidth={stroke} />
      ))}
      {context.existing.sceneAssets.map((a) => (
        <polygon key={a.id} points={pts(footprintOutline(a.footprint))} fill="none" stroke={EXISTING_COLOR} strokeWidth={stroke} strokeDasharray={`${stroke * 3} ${stroke * 2}`} />
      ))}

      {/* Flat items (rugs) first so furniture draws on top. */}
      {[...resolution.sceneAssets]
        .sort((p, q) => Number(q.flat) - Number(p.flat))
        .map((a) => (
          <polygon
            key={a.clientId}
            points={pts(a.outline)}
            fill={a.flat ? `${ASSET_COLOR}14` : `${ASSET_COLOR}33`}
            stroke={highlight.has(a.clientId) ? WARN_COLOR : ASSET_COLOR}
            strokeWidth={stroke * (highlight.has(a.clientId) ? 2 : 1)}
            strokeDasharray={a.flat ? `${stroke * 4} ${stroke * 2}` : undefined}
          >
            <title>{a.name}</title>
          </polygon>
        ))}
      {resolution.cabinets.map((c) => (
        <polygon
          key={c.clientId}
          points={pts(c.outline)}
          fill={`${CAB_COLOR}40`}
          stroke={highlight.has(c.clientId) ? WARN_COLOR : CAB_COLOR}
          strokeWidth={stroke * (highlight.has(c.clientId) ? 2 : 1)}
        >
          <title>{c.name}</title>
        </polygon>
      ))}
    </svg>
  );
}

function IssueList({ issues }: { issues: PlannerIssue[] }) {
  if (issues.length === 0) return null;
  const errors = issues.filter((i) => i.severity === "error");
  const warnings = issues.filter((i) => i.severity === "warning");
  return (
    <div className="space-y-1.5">
      {[...errors, ...warnings].map((i, idx) => (
        <div
          key={`${i.code}-${i.clientId ?? ""}-${idx}`}
          className="text-[11px] leading-snug rounded-md px-2 py-1.5 flex gap-1.5"
          style={{
            background: i.severity === "error" ? "#ef444414" : "#f59e0b12",
            color: i.severity === "error" ? ERROR_COLOR : WARN_COLOR,
            border: `1px solid ${i.severity === "error" ? "#ef444433" : "#f59e0b30"}`,
          }}
        >
          <span className="flex-shrink-0">{i.severity === "error" ? "✕" : "!"}</span>
          <span>{i.message}</span>
        </div>
      ))}
    </div>
  );
}

export function RoomDesignResult({
  response,
  applyState,
  onApply,
}: {
  response: RoomDesignResponse;
  applyState: RoomDesignApplyState;
  onApply: (plan: RoomDesignPlan) => void;
}) {
  const [removed, setRemoved] = useState<string[]>([]);
  const [open, setOpen] = useState<"items" | "notes" | null>("items");

  const plan = useMemo(() => removePlanItems(response.plan, removed), [response.plan, removed]);
  const resolution = useMemo(
    () =>
      removed.length === 0
        ? response.resolution
        : resolveRoomDesignPlan({ plan, context: response.context, catalog: response.catalog }),
    [removed.length, response, plan],
  );

  const { summary } = resolution;
  const wallLabel = new Map(response.context.walls.map((w) => [w.id, `${w.label} · ${w.side}`]));
  const issuesById = new Map<string, PlannerIssue[]>();
  for (const i of resolution.issues) {
    if (!i.clientId) continue;
    issuesById.set(i.clientId, [...(issuesById.get(i.clientId) ?? []), i]);
  }
  const highlight = new Set(resolution.issues.filter((i) => i.clientId).map((i) => i.clientId!));
  const locked = applyState.status === "applying" || applyState.status === "applied";

  const items = [
    ...plan.cabinets.map((c) => ({
      clientId: c.clientId,
      label: c.name,
      detail: `${c.type.replace("_", " ")} · ${mm2ft(c.width)} W${c.placement.kind === "wall" ? ` · ${wallLabel.get(c.placement.wallId) ?? c.placement.wallId}` : " · free-standing"}`,
      kind: "cabinet" as const,
    })),
    ...plan.sceneAssets.map((a) => {
      const entry = response.catalog.find((e) => e.id === a.assetDefinitionId);
      return {
        clientId: a.clientId,
        label: entry?.name ?? "Unknown asset",
        detail: entry ? `${entry.kind.replace("_", " ")} · from your asset library` : "not in your asset library",
        kind: "asset" as const,
      };
    }),
  ];

  return (
    <div className="space-y-3">
      <div className="rounded-xl overflow-hidden" style={{ border: `1px solid ${ACCENT}44` }}>
        <div style={{ background: `linear-gradient(135deg, ${ACCENT}18 0%, #22d3ee0a 100%)`, padding: "12px 14px 10px" }}>
          <div className="flex items-center justify-between mb-1.5">
            <span className="text-[10px] font-bold uppercase tracking-widest" style={{ color: ACCENT }}>
              Room design · {plan.roomType}
            </span>
            {plan.style && <span className="text-[10px] text-gray-500 truncate ml-2">{plan.style}</span>}
          </div>
          <p className="text-xs text-gray-300 leading-relaxed">{plan.concept}</p>
        </div>
        <div className="p-2" style={{ background: "#0D0F12" }}>
          <PlanPreview context={response.context} resolution={resolution} highlight={highlight} />
          <div className="flex flex-wrap gap-x-3 gap-y-1 mt-2 text-[10px] text-gray-500">
            <span><span style={{ color: CAB_COLOR }}>■</span> cabinets</span>
            <span><span style={{ color: ASSET_COLOR }}>■</span> scene assets</span>
            {(response.context.existing.cabinets.length > 0 || response.context.existing.sceneAssets.length > 0) && (
              <span><span style={{ color: EXISTING_COLOR }}>■</span> already in room</span>
            )}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-1.5 text-center">
        {[
          { n: summary.cabinetCount, label: "cabinets" },
          { n: summary.sceneAssetCount, label: "assets" },
          { n: summary.wallsUsed.length, label: summary.wallsUsed.length === 1 ? "wall used" : "walls used" },
        ].map((s) => (
          <div key={s.label} className="rounded-lg py-2" style={{ background: "#0D0F12", border: "1px solid #1E2226" }}>
            <p className="text-base font-bold text-white leading-none">{s.n}</p>
            <p className="text-[10px] text-gray-500 mt-1">{s.label}</p>
          </div>
        ))}
      </div>

      {summary.unavailableAssets.length > 0 && (
        <div className="rounded-lg p-2.5" style={{ background: "#0D0F12", border: "1px solid #1E2226" }}>
          <p className="text-[10px] text-gray-500 uppercase tracking-widest mb-1">Unavailable from asset library</p>
          {summary.unavailableAssets.map((u, i) => (
            <p key={i} className="text-xs text-gray-400">
              {u.quantity} × {u.description}
            </p>
          ))}
          <p className="text-[10px] text-gray-600 mt-1">Not added — upload a matching asset to your library to include it.</p>
        </div>
      )}

      <IssueList issues={resolution.issues} />

      {(
        [
          { key: "items", label: `Plan items (${items.length})` },
          { key: "notes", label: "Design notes" },
        ] as const
      ).map(({ key, label }) => (
        <div key={key} style={{ border: "1px solid #1E2226", borderRadius: 8, overflow: "hidden" }}>
          <button
            className="w-full flex items-center justify-between px-3 py-2 text-left"
            style={{ background: open === key ? "#111417" : "#0D0F12" }}
            onClick={() => setOpen(open === key ? null : key)}
          >
            <span className="text-[10px] font-bold uppercase tracking-widest text-gray-400">{label}</span>
            <span className="text-gray-600 text-[10px]">{open === key ? "▲" : "▼"}</span>
          </button>
          {open === key && (
            <div className="px-3 pb-3 pt-1 space-y-1.5" style={{ background: "#0D0F12" }}>
              {key === "items" &&
                items.map((it) => {
                  const itemIssues = issuesById.get(it.clientId) ?? [];
                  const hasError = itemIssues.some((i) => i.severity === "error");
                  return (
                    <div
                      key={it.clientId}
                      className="flex items-center gap-2 rounded-md px-2 py-1.5"
                      style={{ background: "#111417", border: `1px solid ${hasError ? "#ef444444" : "#1E2226"}` }}
                    >
                      <span className="text-[10px] flex-shrink-0" style={{ color: it.kind === "cabinet" ? CAB_COLOR : ASSET_COLOR }}>
                        ■
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs text-white truncate">{it.label}</p>
                        <p className="text-[10px] text-gray-500 truncate capitalize">{it.detail}</p>
                      </div>
                      {!locked && (
                        <button
                          type="button"
                          onClick={() => setRemoved((r) => [...r, it.clientId])}
                          className="text-[10px] text-gray-500 hover:text-white px-1.5 py-0.5 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c8852a]"
                          aria-label={`Remove ${it.label} from the plan`}
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  );
                })}
              {key === "notes" &&
                [...plan.designNotes, ...plan.assumptions].map((n, i) => (
                  <div key={i} className="flex gap-2 text-xs text-gray-400">
                    <span style={{ color: ACCENT }} className="flex-shrink-0">→</span>
                    {n}
                  </div>
                ))}
            </div>
          )}
        </div>
      ))}

      <p className="text-[10px] text-gray-600 leading-relaxed">
        Room Design adds to this room — existing cabinets and assets are kept, nothing is removed. Layout checks use
        planning clearances only; they are not a building-code or manufacturing check.
      </p>

      {applyState.status === "applied" ? (
        <div
          className="w-full py-2.5 rounded-lg text-sm font-bold text-center"
          style={{ background: "#22c55e22", color: "#22c55e", border: "1px solid #22c55e44" }}
        >
          ✓ Applied {applyState.cabinets} cabinet{applyState.cabinets === 1 ? "" : "s"} and {applyState.sceneAssets} asset
          {applyState.sceneAssets === 1 ? "" : "s"}
          {applyState.partsPending > 0 && (
            <span className="block text-[10px] font-normal text-gray-400 mt-0.5">
              Parts for {applyState.partsPending} cabinet{applyState.partsPending === 1 ? "" : "s"} will finish generating on the next load.
            </span>
          )}
        </div>
      ) : (
        <>
          {applyState.status === "error" && (
            <div className="text-xs p-2.5 rounded-lg space-y-1" style={{ background: "#ef444422", color: ERROR_COLOR, border: "1px solid #ef444444" }}>
              <p>{applyState.message}</p>
              {applyState.issues?.slice(0, 5).map((m, i) => (
                <p key={i} className="text-[11px] opacity-90">• {m}</p>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={() => onApply(plan)}
            disabled={!summary.canApply || applyState.status === "applying"}
            className="w-full py-2.5 rounded-lg text-sm font-bold transition-all disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-[#c8852a]"
            style={{
              background: summary.canApply ? ACCENT : `${ACCENT}33`,
              color: summary.canApply ? "#fff" : `${ACCENT}88`,
            }}
          >
            {applyState.status === "applying"
              ? "Applying design…"
              : summary.canApply
                ? `Apply Design${summary.warningCount > 0 ? ` (${summary.warningCount} warning${summary.warningCount === 1 ? "" : "s"})` : ""}`
                : resolution.plan.cabinets.length + resolution.plan.sceneAssets.length === 0
                  ? "Nothing to apply"
                  : `${summary.errorCount} blocking issue${summary.errorCount === 1 ? "" : "s"} — remove flagged items to apply`}
          </button>
        </>
      )}
    </div>
  );
}
