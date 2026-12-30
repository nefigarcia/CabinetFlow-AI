import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

// Per-model token prices, from software-factory/config/pricing.json (a
// versioned file the operator updates — never guessed in code). A model
// with no price entry is "budget information unavailable", which blocks
// paid execution (Part 20).

export interface ModelPrice {
  inputPerMTok: number;
  outputPerMTok: number;
  cacheReadPerMTok?: number;
  source: string;
  verifiedAt: string;
}

export type PriceTable = Record<string, ModelPrice>;

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PRICING_PATH = resolve(HERE, "../../config/pricing.json");

export function loadPricing(path = DEFAULT_PRICING_PATH): PriceTable {
  const raw = JSON.parse(readFileSync(path, "utf8")) as { models: PriceTable };
  for (const [key, p] of Object.entries(raw.models)) {
    if (!(p.inputPerMTok >= 0 && p.outputPerMTok >= 0)) throw new Error(`Invalid price for ${key}`);
  }
  return raw.models;
}

/** `provider:model` key → price, or null when unknown. Mock is free. */
export function priceFor(table: PriceTable, provider: string, model: string): ModelPrice | null {
  if (provider === "mock") return { inputPerMTok: 0, outputPerMTok: 0, source: "mock", verifiedAt: "n/a" };
  return table[`${provider}:${model}`] ?? null;
}

export function costUsd(price: ModelPrice, usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number }): number {
  const cacheRead = usage.cacheReadTokens ?? 0;
  const uncachedInput = Math.max(0, usage.inputTokens - cacheRead);
  return (
    (uncachedInput * price.inputPerMTok +
      cacheRead * (price.cacheReadPerMTok ?? price.inputPerMTok) +
      usage.outputTokens * price.outputPerMTok) /
    1_000_000
  );
}
