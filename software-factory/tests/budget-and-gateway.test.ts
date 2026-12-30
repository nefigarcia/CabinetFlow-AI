import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BudgetExceeded, BudgetManager } from "../src/budget/budget-manager.js";
import { costUsd, type PriceTable } from "../src/budget/pricing.js";
import { loadConfig } from "../src/config/env.js";
import { MockProvider } from "../src/providers/mock.js";
import { loadRoutes, MODEL_ROLES, ModelGateway, parseRoute, type ModelRole, type ModelRoute } from "../src/providers/gateway.js";
import { ProviderError, type ModelProvider, type ModelRequest } from "../src/providers/types.js";

const tmp = () => mkdtemp(join(tmpdir(), "sf-test-"));
const limits = { dailyUsd: 1, weeklyUsd: 3, monthlyUsd: 10, maxCostPerTaskUsd: 0.5 };

describe("budget manager", () => {
  it("reserves, reconciles and enforces daily limits", async () => {
    const b = new BudgetManager(join(await tmp(), "ledger.jsonl"), limits);
    const r1 = await b.reserve("t1", "a", 0.4);
    await b.reconcile(r1, { usd: 0.1, inputTokens: 1, outputTokens: 1, model: "x" });
    expect((await b.spent()).day).toBeCloseTo(0.1);
    await b.reserve("t2", "a", 0.45);
    await b.reserve("t3", "a", 0.45);
    await expect(b.reserve("t4", "a", 0.1)).rejects.toBeInstanceOf(BudgetExceeded);
  });

  it("refuses tasks above the per-task cap and unknown estimates", async () => {
    const b = new BudgetManager(join(await tmp(), "ledger.jsonl"), limits);
    await expect(b.reserve("t", "a", 0.6)).rejects.toThrow(/per-task/);
    await expect(b.reserve("t", "a", Number.NaN)).rejects.toThrow(/unavailable/);
  });

  it("released holds free the budget; unreconciled holds keep counting", async () => {
    const b = new BudgetManager(join(await tmp(), "ledger.jsonl"), limits);
    const r = await b.reserve("t", "a", 0.5);
    await b.release(r);
    expect((await b.spent()).day).toBe(0);
    await b.reserve("t", "a", 0.5);
    expect((await b.spent()).day).toBeCloseTo(0.5);
  });

  it("concurrent reservations can never jointly exceed the limit", async () => {
    const b = new BudgetManager(join(await tmp(), "ledger.jsonl"), limits);
    const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => b.reserve(`t${i}`, "a", 0.3)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3); // 3 × 0.3 ≤ 1 < 4 × 0.3
    expect((await b.spent()).day).toBeLessThanOrEqual(1);
  });

  it("weekly and monthly windows are enforced independently", async () => {
    let now = new Date("2026-12-28T10:00:00Z"); // Monday
    const b = new BudgetManager(join(await tmp(), "ledger.jsonl"), { ...limits, dailyUsd: 1, weeklyUsd: 1.5 }, () => now);
    await b.reserve("t", "a", 0.5);
    await b.reserve("t", "a", 0.5);
    now = new Date("2026-12-29T10:00:00Z");
    await b.reserve("t", "a", 0.5);
    await expect(b.reserve("t", "a", 0.1)).rejects.toThrow(/weekly/);
  });
});

describe("pricing", () => {
  it("bills cached input at the cache rate", () => {
    expect(costUsd({ inputPerMTok: 5, outputPerMTok: 25, cacheReadPerMTok: 0.5, source: "", verifiedAt: "" }, { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 1_000_000 })).toBeCloseTo(0.5);
  });
});

function routes(over: Partial<Record<ModelRole, ModelRoute | null>> = {}): Record<ModelRole, ModelRoute | null> {
  const base = Object.fromEntries(MODEL_ROLES.map((r) => [r, { provider: "anthropic", model: "claude-test" }])) as Record<ModelRole, ModelRoute | null>;
  return { ...base, ...over };
}

class FakeLive implements ModelProvider {
  readonly id = "anthropic" as const;
  calls = 0;
  constructor(private readonly behaviour: "ok" | "auth" | "timeout" | "invalid") {}
  isConfigured() {
    return true;
  }
  capabilities() {
    return { vision: true, structuredOutput: true };
  }
  async generate<T>(model: string, req: ModelRequest<T>) {
    this.calls++;
    if (this.behaviour === "auth") throw new ProviderError("auth", "bad key", false);
    if (this.behaviour === "timeout") throw new ProviderError("timeout", "slow", true);
    const usage = { inputTokens: 1_000, outputTokens: 500, cacheReadTokens: 0 };
    if (this.behaviour === "invalid") throw new ProviderError("invalid_output", "bad json", true, usage);
    return { provider: "anthropic" as const, model, text: "{}", parsed: req.schema ? req.schema.validate({}) : undefined, usage, stopReason: "end_turn", latencyMs: 5 };
  }
}

const PRICES: PriceTable = { "anthropic:claude-test": { inputPerMTok: 5, outputPerMTok: 25, source: "test", verifiedAt: "test" } };
const req: ModelRequest = { prompt: "hello", maxOutputTokens: 1_000, timeoutMs: 10_000 };
const ctx = { taskId: "t", agentId: "a", role: "code_review" as const };

async function gateway(env: Record<string, string>, provider: ModelProvider, prices = PRICES, r = routes()) {
  const dir = await tmp();
  const config = { ...loadConfig({ SF_DATA_DIR: dir, ...env }), dataDir: dir };
  const budget = new BudgetManager(join(dir, "ledger.jsonl"), { dailyUsd: 5, weeklyUsd: 25, monthlyUsd: 100, maxCostPerTaskUsd: 1 });
  return { gw: new ModelGateway(config, { anthropic: provider }, r, prices, budget, new MockProvider()), budget };
}

describe("model gateway", () => {
  it("uses the deterministic mock unless live AI is explicitly enabled", async () => {
    const live = new FakeLive("ok");
    const { gw, budget } = await gateway({}, live);
    const res = await gw.generate(ctx, req);
    expect(res.provider).toBe("mock");
    expect(live.calls).toBe(0);
    expect((await budget.spent()).day).toBe(0);
  });

  it("live calls reserve then reconcile actual usage", async () => {
    const live = new FakeLive("ok");
    const { gw, budget } = await gateway({ SF_LIVE_AI_ENABLED: "true" }, live);
    const res = await gw.generate(ctx, req);
    expect(res.provider).toBe("anthropic");
    expect((await budget.spent()).day).toBeCloseTo((1_000 * 5 + 500 * 25) / 1e6);
  });

  it("refuses paid execution when the model has no verified price", async () => {
    const live = new FakeLive("ok");
    const { gw } = await gateway({ SF_LIVE_AI_ENABLED: "true" }, live, {});
    await expect(gw.generate(ctx, req)).rejects.toThrow(/No verified price/);
    expect(live.calls).toBe(0);
  });

  it("emergency stop blocks every call, mock included", async () => {
    const { gw } = await gateway({ SF_EMERGENCY_STOP: "true" }, new FakeLive("ok"));
    await expect(gw.generate(ctx, req)).rejects.toThrow(/EMERGENCY/);
  });

  it("unbilled failures release the hold; billed failures reconcile; unknown billing keeps the hold", async () => {
    let g = await gateway({ SF_LIVE_AI_ENABLED: "true" }, new FakeLive("auth"));
    await expect(g.gw.generate(ctx, req)).rejects.toThrow();
    expect((await g.budget.spent()).day).toBe(0);

    g = await gateway({ SF_LIVE_AI_ENABLED: "true" }, new FakeLive("invalid"));
    await expect(g.gw.generate(ctx, req)).rejects.toThrow();
    expect((await g.budget.spent()).day).toBeCloseTo((1_000 * 5 + 500 * 25) / 1e6);

    g = await gateway({ SF_LIVE_AI_ENABLED: "true" }, new FakeLive("timeout"));
    await expect(g.gw.generate(ctx, req)).rejects.toThrow();
    expect((await g.budget.spent()).day).toBeGreaterThan(0); // worst case kept
  });

  it("roles without a configured model are unavailable", async () => {
    const { gw } = await gateway({ SF_LIVE_AI_ENABLED: "true" }, new FakeLive("ok"), PRICES, routes({ code_review: null }));
    await expect(gw.generate(ctx, req)).rejects.toThrow(/No model configured/);
  });

  it("redacts secrets before anything reaches a provider", async () => {
    const mock = new MockProvider();
    const dir = await tmp();
    const config = { ...loadConfig({ SF_DATA_DIR: dir }), dataDir: dir };
    const gw = new ModelGateway(config, {}, routes(), PRICES, new BudgetManager(join(dir, "l.jsonl"), limits), mock);
    await gw.generate(ctx, { ...req, prompt: "key sk-ant-abcdefghijklmnop and mysql://u:p@host/db" });
    expect(mock.calls[0]!.request.prompt).not.toMatch(/sk-ant-|mysql:\/\//);
  });

  it("model routes come from config with env overrides and validation", () => {
    expect(parseRoute("openai:gpt-test-1")).toEqual({ provider: "openai", model: "gpt-test-1" });
    expect(() => parseRoute("openai gpt")).toThrow();
    const r = loadRoutes({ SF_MODEL_CODE_REVIEW: "openai:gpt-test-1" });
    expect(r.code_review).toEqual({ provider: "openai", model: "gpt-test-1" });
    expect(r.implementation?.provider).toBe("anthropic");
  });
});
