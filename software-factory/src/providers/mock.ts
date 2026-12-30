import { createHash } from "node:crypto";
import {
  ProviderError,
  parseStructured,
  type ModelCapabilities,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
} from "./types.js";

// Deterministic mock provider — the default whenever SF_LIVE_AI_ENABLED is
// false. Same request → same response, zero cost, no network. Responses come
// from a registered responder (tests / recorded replays) or a fixed,
// clearly-labelled placeholder. Results from this provider are NEVER
// reported as model performance.

export type MockResponder = (request: ModelRequest, model: string) => string | object | Error | undefined;

export class MockProvider implements ModelProvider {
  readonly id = "mock" as const;
  readonly calls: { model: string; request: ModelRequest }[] = [];

  constructor(private readonly responder?: MockResponder) {}

  isConfigured(): boolean {
    return true;
  }

  capabilities(): ModelCapabilities {
    return { vision: true, structuredOutput: true };
  }

  async generate<T>(model: string, req: ModelRequest<T>): Promise<ModelResponse<T>> {
    this.calls.push({ model, request: req });
    const digest = createHash("sha256").update(`${model}\n${req.system ?? ""}\n${req.prompt}`).digest("hex").slice(0, 12);
    const out = this.responder?.(req as ModelRequest, model);
    if (out instanceof Error) throw out instanceof ProviderError ? out : new ProviderError("server", out.message, false);
    const text =
      out === undefined
        ? JSON.stringify({ mock: true, digest, note: "Deterministic mock response — not a model judgement." })
        : typeof out === "string"
          ? out
          : JSON.stringify(out);
    const usage = { inputTokens: Math.ceil(req.prompt.length / 4), outputTokens: Math.ceil(text.length / 4), cacheReadTokens: 0 };
    return {
      provider: "mock",
      model,
      text,
      parsed: req.schema ? parseStructured(text, req.schema, usage) : undefined,
      usage,
      stopReason: "end_turn",
      latencyMs: 0,
    };
  }
}
