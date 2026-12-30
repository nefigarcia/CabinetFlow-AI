import { appendFile, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FactoryConfig } from "../config/env.js";
import { BudgetExceeded, type BudgetManager } from "../budget/budget-manager.js";
import { costUsd, priceFor, type PriceTable } from "../budget/pricing.js";
import { redact } from "../security/redact.js";
import { MockProvider } from "./mock.js";
import {
  ProviderError,
  estimateInputTokens,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
  type ProviderId,
} from "./types.js";

// The ONLY path from agents to AI providers. Per call it:
//   1. honours SF_EMERGENCY_STOP and the factory master switch,
//   2. routes to the deterministic mock unless SF_LIVE_AI_ENABLED,
//   3. resolves provider:model for the requested role,
//   4. refuses when the price is unknown (budget info unavailable),
//   5. reserves the worst-case cost, calls, reconciles actual usage,
//   6. records usage per role/model for measured model comparison.

export const MODEL_ROLES = [
  "product_strategy",
  "product_research",
  "code_analysis",
  "architecture",
  "implementation",
  "code_review",
  "visual_evaluation",
  "design_evaluation",
  "qa_exploration",
  "report_generation",
  "classification",
  "independent_review",
] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];

export interface ModelRoute {
  provider: ProviderId;
  model: string;
}

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MODELS_PATH = resolve(HERE, "../../config/models.json");

export function parseRoute(value: string | null | undefined): ModelRoute | null {
  if (!value) return null;
  const m = /^(anthropic|openai|mock):([A-Za-z0-9._-]+)$/.exec(value.trim());
  if (!m) throw new Error(`Invalid model route "${value}" — expected provider:model`);
  return { provider: m[1] as ProviderId, model: m[2]! };
}

export function loadRoutes(env: NodeJS.ProcessEnv = process.env, path = DEFAULT_MODELS_PATH): Record<ModelRole, ModelRoute | null> {
  const file = JSON.parse(readFileSync(path, "utf8")) as { roles: Record<string, string | null> };
  const out = {} as Record<ModelRole, ModelRoute | null>;
  for (const role of MODEL_ROLES) {
    const override = env[`SF_MODEL_${role.toUpperCase()}`];
    out[role] = parseRoute(override !== undefined && override.trim() !== "" ? override : file.roles[role]);
  }
  return out;
}

export interface CallContext {
  taskId: string;
  agentId: string;
  role: ModelRole;
}

export interface UsageRecord {
  at: string;
  taskId: string;
  agentId: string;
  role: ModelRole;
  provider: ProviderId;
  model: string;
  live: boolean;
  ok: boolean;
  errorKind?: string;
  inputTokens: number;
  outputTokens: number;
  usd: number;
  latencyMs: number;
}

export class ModelGateway {
  private readonly mock: ModelProvider;

  constructor(
    private readonly config: FactoryConfig,
    private readonly providers: Partial<Record<ProviderId, ModelProvider>>,
    private readonly routes: Record<ModelRole, ModelRoute | null>,
    private readonly pricing: PriceTable,
    private readonly budget: BudgetManager,
    mock?: ModelProvider,
  ) {
    this.mock = mock ?? new MockProvider();
  }

  /** What a role would use right now, without calling anything. */
  describe(role: ModelRole): { route: ModelRoute | null; live: boolean; priced: boolean; configured: boolean } {
    const route = this.routes[role];
    const provider = route ? this.providers[route.provider] : undefined;
    return {
      route,
      live: this.config.liveAi,
      priced: route ? priceFor(this.pricing, route.provider, route.model) !== null : false,
      configured: Boolean(provider?.isConfigured()),
    };
  }

  async generate<T>(ctx: CallContext, request: ModelRequest<T>): Promise<ModelResponse<T>> {
    if (this.config.emergencyStop) throw new ProviderError("unavailable", "SF_EMERGENCY_STOP is set", false);
    const maxOut = Math.min(request.maxOutputTokens, this.config.limits.maxTokensPerTask);
    const req: ModelRequest<T> = {
      ...request,
      system: request.system ? redact(request.system) : undefined,
      prompt: redact(request.prompt),
      maxOutputTokens: maxOut,
      timeoutMs: Math.min(request.timeoutMs, this.config.limits.maxTaskDurationSec * 1000),
    };

    const route = this.routes[ctx.role];
    if (!route) throw new ProviderError("unavailable", `No model configured for role ${ctx.role}`, false);

    // Offline by default: deterministic mock, no spend, labelled as such.
    if (!this.config.liveAi || route.provider === "mock") {
      return this.record(ctx, { ...route, provider: "mock" }, false, () => this.mock.generate(route.model, req));
    }

    const provider = this.providers[route.provider];
    if (!provider?.isConfigured()) {
      throw new ProviderError("unavailable", `${route.provider} is not configured for role ${ctx.role}`, false);
    }
    if (req.images?.length && !provider.capabilities(route.model).vision) {
      throw new ProviderError("bad_request", `${route.provider}:${route.model} does not accept images`, false);
    }
    const price = priceFor(this.pricing, route.provider, route.model);
    if (!price) {
      throw new BudgetExceeded(`No verified price for ${route.provider}:${route.model} — refusing paid execution`);
    }
    const worstCase = costUsd(price, { inputTokens: estimateInputTokens(req), outputTokens: maxOut });
    const hold = await this.budget.reserve(ctx.taskId, ctx.agentId, worstCase);

    try {
      const res = await this.record(ctx, route, true, () => provider.generate(route.model, req), price);
      await this.budget.reconcile(hold, {
        usd: costUsd(price, res.usage),
        inputTokens: res.usage.inputTokens,
        outputTokens: res.usage.outputTokens,
        model: `${route.provider}:${route.model}`,
      });
      return res;
    } catch (err) {
      if (err instanceof ProviderError && err.usage) {
        await this.budget.reconcile(hold, {
          usd: costUsd(price, err.usage),
          inputTokens: err.usage.inputTokens,
          outputTokens: err.usage.outputTokens,
          model: `${route.provider}:${route.model}`,
        });
      } else if (err instanceof ProviderError && !err.maybeBilled) {
        await this.budget.release(hold);
      }
      // Otherwise the hold stays as spent (unknown billing → never under-count).
      throw err;
    }
  }

  private async record<T>(
    ctx: CallContext,
    route: ModelRoute,
    live: boolean,
    call: () => Promise<ModelResponse<T>>,
    price?: ReturnType<typeof priceFor>,
  ): Promise<ModelResponse<T>> {
    const started = Date.now();
    const base = { at: new Date().toISOString(), taskId: ctx.taskId, agentId: ctx.agentId, role: ctx.role, provider: route.provider, model: route.model, live };
    try {
      const res = await call();
      await this.appendUsage({
        ...base,
        ok: true,
        inputTokens: res.usage.inputTokens,
        outputTokens: res.usage.outputTokens,
        usd: price ? costUsd(price, res.usage) : 0,
        latencyMs: res.latencyMs || Date.now() - started,
      });
      return res;
    } catch (err) {
      await this.appendUsage({
        ...base,
        ok: false,
        errorKind: err instanceof ProviderError ? err.kind : "unknown",
        inputTokens: err instanceof ProviderError ? err.usage?.inputTokens ?? 0 : 0,
        outputTokens: err instanceof ProviderError ? err.usage?.outputTokens ?? 0 : 0,
        usd: price && err instanceof ProviderError && err.usage ? costUsd(price, err.usage) : 0,
        latencyMs: Date.now() - started,
      });
      throw err;
    }
  }

  private async appendUsage(record: UsageRecord): Promise<void> {
    const path = join(this.config.dataDir, "usage.jsonl");
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, JSON.stringify(record) + "\n");
  }
}
