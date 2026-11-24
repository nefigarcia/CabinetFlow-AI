import type { SceneAssetDefinitionRecord } from "../sceneAssets/definition-persistence";
import type { SceneAssetCategory } from "../sceneAssets/scene-asset-category";
import type { RoomType } from "../sceneAssets/room-type";
import { getRecommendedCategoriesForRoomType } from "../sceneAssets/room-type-catalog-policy";

// Compact Scene Asset catalog for the AI Space Planner.
//
// The model may ONLY select assets from this list. It is built on the
// server from DB-backed SceneAssetDefinitions visible to the caller's org
// (SYSTEM + own ORGANIZATION, active only). No GLB bytes, URLs, storage
// keys, provenance, or large metadata ever reach the model.
//
// Semantic kind ("sofa", "coffee_table", "refrigerator"…) is DERIVED from
// existing metadata — an explicit `metadata.planning.kind` when present,
// otherwise name / tags / description keywords, otherwise the category.
// No schema change or migration.

export type PlanningAssetMount = "floor" | "wall";

export interface PlanningAssetEntry {
  id: string;
  name: string;
  category: SceneAssetCategory;
  /** Semantic planning kind (see PLANNING_ASSET_KINDS). */
  kind: string;
  mount: PlanningAssetMount;
  /** Flat floor items (rugs) never block furniture standing on them. */
  flat: boolean;
  widthMm: number;
  depthMm: number;
  heightMm: number;
  tags?: string[];
  description?: string;
}

/** Fields of a DB record the catalog builder reads. */
export type PlanningAssetSource = Pick<
  SceneAssetDefinitionRecord,
  | "id"
  | "scope"
  | "orgId"
  | "name"
  | "description"
  | "category"
  | "widthMm"
  | "heightMm"
  | "depthMm"
  | "placement"
  | "collision"
  | "tags"
  | "active"
  | "metadata"
>;

export type CatalogExclusionReason = "not_visible" | "archived" | "unsupported_mount" | "invalid_dimensions";

export interface PlanningAssetCatalog {
  entries: PlanningAssetEntry[];
  /** Visible + placeable entries dropped by the size cap. */
  omittedCount: number;
  excluded: { id: string; reason: CatalogExclusionReason }[];
}

// Ordered: the first matching rule wins, so specific phrases precede
// generic ones ("coffee table" before "table", "dishwasher" before
// "washer").
const KIND_RULES: ReadonlyArray<{ kind: string; patterns: RegExp[] }> = [
  { kind: "sofa", patterns: [/\bsectional\b/, /\bsofa\b/, /\bcouch\b/, /\bloveseat\b/, /\bsettee\b/] },
  { kind: "coffee_table", patterns: [/\bcoffee[\s-]?table\b/, /\bcocktail[\s-]?table\b/] },
  { kind: "side_table", patterns: [/\b(side|end|accent)[\s-]?table\b/, /\bnight[\s-]?stand\b/, /\bbedside\b/] },
  { kind: "dining_table", patterns: [/\bdining[\s-]?table\b/, /\bkitchen[\s-]?table\b/] },
  { kind: "stool", patterns: [/\bstool\b/, /\bbar[\s-]?chair\b/] },
  { kind: "armchair", patterns: [/\barm[\s-]?chair\b/, /\blounge[\s-]?chair\b/, /\baccent[\s-]?chair\b/, /\brecliner\b/] },
  { kind: "chair", patterns: [/\bchair\b/] },
  { kind: "desk", patterns: [/\bdesk\b/] },
  { kind: "bed", patterns: [/\bbed\b/] },
  { kind: "shelving", patterns: [/\bbook[\s-]?(case|shelf)\b/, /\bshelving\b/] },
  { kind: "table", patterns: [/\btable\b/] },
  { kind: "refrigerator", patterns: [/\brefrigerator\b/, /\bfridge\b/, /\bfreezer\b/] },
  { kind: "dishwasher", patterns: [/\bdish[\s-]?washer\b/] },
  { kind: "hood", patterns: [/\b(range|vent|extractor)[\s-]?hood\b/] },
  { kind: "range", patterns: [/\brange\b/, /\bstove\b/, /\bcook[\s-]?top\b/, /\boven\b/] },
  { kind: "microwave", patterns: [/\bmicrowave\b/] },
  { kind: "washer", patterns: [/\bwasher\b/, /\bwashing[\s-]?machine\b/] },
  { kind: "dryer", patterns: [/\bdryer\b/] },
  { kind: "sink", patterns: [/\bsink\b/, /\bbasin\b/] },
  { kind: "toilet", patterns: [/\btoilet\b/, /\bwc\b/] },
  { kind: "bathtub", patterns: [/\b(bath)?tub\b/] },
  { kind: "shower", patterns: [/\bshower\b/] },
  { kind: "tv", patterns: [/\btv\b/, /\btelevision\b/] },
  { kind: "pendant", patterns: [/\bpendant\b/, /\bchandelier\b/] },
  { kind: "lamp", patterns: [/\blamp\b/] },
  { kind: "plant", patterns: [/\bplant\b/, /\bficus\b/, /\bmonstera\b/, /\bpalm\b/, /\btree\b/] },
  { kind: "rug", patterns: [/\brug\b/, /\bcarpet\b/] },
  { kind: "wall_decor", patterns: [/\bpainting\b/, /\bart(work)?\b/, /\bmirror\b/, /\bposter\b/, /\bframe\b/] },
];

/** Every semantic kind the catalog can emit (rule kinds + category fallbacks). */
export const PLANNING_ASSET_KINDS: readonly string[] = [
  ...KIND_RULES.map((r) => r.kind),
  "appliance",
  "furniture",
  "plumbing",
  "lighting",
  "decor",
  "electronics",
  "fixture",
];

const CATEGORY_FALLBACK_KIND: Record<SceneAssetCategory, string> = {
  appliance: "appliance",
  furniture: "furniture",
  plumbing: "plumbing",
  lighting: "lighting",
  decor: "decor",
  plant: "plant",
  rug: "rug",
  electronics: "electronics",
  fixture: "fixture",
};

function textOf(source: Pick<PlanningAssetSource, "name" | "tags" | "description">): string {
  return [source.name, ...(source.tags ?? []), source.description ?? ""].join(" ").toLowerCase();
}

/** Semantic planning kind for a definition. */
export function derivePlanningAssetKind(
  source: Pick<PlanningAssetSource, "name" | "tags" | "description" | "category" | "metadata">,
): string {
  const explicit = (source.metadata as { planning?: { kind?: unknown } } | null | undefined)?.planning?.kind;
  if (typeof explicit === "string" && PLANNING_ASSET_KINDS.includes(explicit)) return explicit;
  if (source.category === "rug") return "rug";
  if (source.category === "plant") return "plant";
  // Name first (most reliable), then the wider text.
  for (const haystack of [source.name.toLowerCase(), textOf(source)]) {
    for (const rule of KIND_RULES) {
      if (rule.patterns.some((p) => p.test(haystack))) return rule.kind;
    }
  }
  return CATEGORY_FALLBACK_KIND[source.category] ?? "furniture";
}

/** Placement capability from the definition's `placement` flags.
 *  Ceiling- and countertop-only assets are unsupported in V1. */
export function derivePlanningAssetMount(
  source: Pick<PlanningAssetSource, "placement">,
): PlanningAssetMount | null {
  const p = source.placement ?? { floorMounted: true };
  if (p.floorMounted) return "floor";
  if (p.wallMounted) return "wall";
  if (p.ceilingMounted || p.countertopMounted) return null;
  // Explicit all-false flags: fall back to the floor (the default policy).
  return "floor";
}

/** SYSTEM assets are visible to every org; ORGANIZATION assets only to
 *  their own org. Same rule as `canReadSceneAssetDefinition`. */
export function isAssetVisibleToOrg(
  source: Pick<PlanningAssetSource, "scope" | "orgId">,
  orgId: string,
): boolean {
  return source.scope === "system" || (source.scope === "org" && source.orgId === orgId);
}

/** Converts one record to a catalog entry, or reports why it can't be
 *  placed by the planner. */
export function toPlanningAssetEntry(
  source: PlanningAssetSource,
  orgId: string,
): { entry: PlanningAssetEntry } | { reason: CatalogExclusionReason } {
  if (!isAssetVisibleToOrg(source, orgId)) return { reason: "not_visible" };
  if (!source.active) return { reason: "archived" };
  const dims = [source.widthMm, source.depthMm, source.heightMm];
  if (!dims.every((d) => Number.isFinite(d) && d > 0)) return { reason: "invalid_dimensions" };
  const mount = derivePlanningAssetMount(source);
  if (!mount) return { reason: "unsupported_mount" };
  const kind = derivePlanningAssetKind(source);
  const tags = (source.tags ?? []).slice(0, 6);
  const description = source.description?.trim().slice(0, 120);
  return {
    entry: {
      id: source.id,
      name: source.name.slice(0, 80),
      category: source.category,
      kind,
      mount,
      flat: kind === "rug" || source.category === "rug" || source.collision?.enabled === false,
      widthMm: Math.round(source.widthMm),
      depthMm: Math.round(source.depthMm),
      heightMm: Math.round(source.heightMm),
      ...(tags.length > 0 ? { tags } : {}),
      ...(description ? { description } : {}),
    },
  };
}

/** Kinds whose name appears in the prompt — used only for ranking. */
export function kindsMentionedInPrompt(prompt: string): Set<string> {
  const text = prompt.toLowerCase();
  const out = new Set<string>();
  for (const rule of KIND_RULES) {
    if (rule.patterns.some((p) => p.test(text))) out.add(rule.kind);
  }
  return out;
}

/**
 * Builds the compact catalog.
 *   · Visibility + active + supported mount enforced here.
 *   · Deterministic ranking: kinds the prompt mentions → categories
 *     recommended for the room type → name/id.
 *   · `maxPerKind` / `maxEntries` cap the list so token cost stays
 *     bounded as libraries grow. `requiredIds` are never trimmed (used at
 *     apply time so revalidation sees every referenced definition).
 */
export function buildPlanningAssetCatalog(input: {
  records: readonly PlanningAssetSource[];
  orgId: string;
  prompt?: string;
  roomType?: RoomType;
  maxEntries?: number;
  maxPerKind?: number;
  requiredIds?: readonly string[];
}): PlanningAssetCatalog {
  const excluded: PlanningAssetCatalog["excluded"] = [];
  const candidates: PlanningAssetEntry[] = [];
  const seen = new Set<string>();
  for (const record of input.records) {
    if (seen.has(record.id)) continue;
    seen.add(record.id);
    const r = toPlanningAssetEntry(record, input.orgId);
    if ("reason" in r) excluded.push({ id: record.id, reason: r.reason });
    else candidates.push(r.entry);
  }

  const mentioned = input.prompt ? kindsMentionedInPrompt(input.prompt) : new Set<string>();
  const recommended = input.roomType ? getRecommendedCategoriesForRoomType(input.roomType) : [];
  const rank = (e: PlanningAssetEntry) =>
    (mentioned.has(e.kind) ? 0 : 2) + (recommended.includes(e.category) ? 0 : 1);
  candidates.sort(
    (a, b) => rank(a) - rank(b) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );

  const required = new Set(input.requiredIds ?? []);
  const maxEntries = input.maxEntries ?? 60;
  const maxPerKind = input.maxPerKind ?? 6;
  const perKind = new Map<string, number>();
  const entries: PlanningAssetEntry[] = [];
  let omittedCount = 0;
  for (const e of candidates) {
    const n = perKind.get(e.kind) ?? 0;
    const keep = required.has(e.id) || (n < maxPerKind && entries.length < maxEntries);
    if (!keep) {
      omittedCount++;
      continue;
    }
    perKind.set(e.kind, n + 1);
    entries.push(e);
  }
  return { entries, omittedCount, excluded };
}
