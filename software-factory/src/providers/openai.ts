import OpenAI from "openai";
import {
  ProviderError,
  parseStructured,
  type ModelCapabilities,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
} from "./types.js";

// OpenAI adapter (official `openai` SDK, Responses API). Structured output
// uses `text.format` with a strict JSON schema; validated client-side too.

export class OpenAIProvider implements ModelProvider {
  readonly id = "openai" as const;
  private client: OpenAI | null = null;

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  isConfigured(): boolean {
    return Boolean(this.env.SF_OPENAI_API_KEY?.trim());
  }

  capabilities(_model: string): ModelCapabilities {
    // Model-specific vision support is declared in config/models.json
    // (`vision: false` there disables image routing for a model).
    return { vision: true, structuredOutput: true };
  }

  async generate<T>(model: string, req: ModelRequest<T>): Promise<ModelResponse<T>> {
    if (!this.isConfigured()) throw new ProviderError("unavailable", "SF_OPENAI_API_KEY is not set", false);
    // A dedicated factory key (SF_OPENAI_API_KEY) — never the product's.
    this.client ??= new OpenAI({ apiKey: this.env.SF_OPENAI_API_KEY, maxRetries: 2 });
    const started = Date.now();

    let res: OpenAI.Responses.Response;
    try {
      res = await this.client.responses.create(
        {
          model,
          ...(req.system ? { instructions: req.system } : {}),
          max_output_tokens: req.maxOutputTokens,
          input: [
            {
              role: "user",
              content: [
                { type: "input_text", text: req.prompt },
                ...(req.images ?? []).map((img) => ({
                  type: "input_image" as const,
                  image_url: `data:${img.mediaType};base64,${img.base64}`,
                  detail: "auto" as const,
                })),
              ],
            },
          ],
          ...(req.schema
            ? {
                text: {
                  format: {
                    type: "json_schema" as const,
                    name: req.schema.name.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64),
                    schema: req.schema.jsonSchema,
                    strict: true,
                  },
                },
              }
            : {}),
        },
        { timeout: req.timeoutMs },
      );
    } catch (err) {
      throw mapOpenAIError(err);
    }

    const usage = {
      inputTokens: res.usage?.input_tokens ?? 0,
      outputTokens: res.usage?.output_tokens ?? 0,
      cacheReadTokens: res.usage?.input_tokens_details?.cached_tokens ?? 0,
    };
    if (res.status === "incomplete") {
      throw new ProviderError("invalid_output", `Response incomplete: ${res.incomplete_details?.reason ?? "unknown"}`, true, usage);
    }
    for (const item of res.output) {
      if (item.type === "message") {
        for (const part of item.content) {
          if (part.type === "refusal") throw new ProviderError("refusal", "Model declined the request", true, usage);
        }
      }
    }
    const text = res.output_text.trim();
    return {
      provider: "openai",
      model: res.model,
      text,
      parsed: req.schema ? parseStructured(text, req.schema, usage) : undefined,
      usage,
      stopReason: res.status ?? "unknown",
      latencyMs: Date.now() - started,
    };
  }
}

function mapOpenAIError(err: unknown): ProviderError {
  if (err instanceof OpenAI.AuthenticationError || err instanceof OpenAI.PermissionDeniedError) {
    return new ProviderError("auth", "OpenAI authentication failed", false);
  }
  if (err instanceof OpenAI.RateLimitError) return new ProviderError("rate_limit", "OpenAI rate limit", false);
  if (err instanceof OpenAI.BadRequestError || err instanceof OpenAI.NotFoundError) {
    return new ProviderError("bad_request", `OpenAI rejected the request: ${err.message.slice(0, 300)}`, false);
  }
  if (err instanceof OpenAI.APIConnectionTimeoutError) return new ProviderError("timeout", "OpenAI request timed out", true);
  if (err instanceof OpenAI.APIConnectionError) return new ProviderError("server", "OpenAI connection error", false);
  if (err instanceof OpenAI.APIError) return new ProviderError("server", `OpenAI API error ${err.status}`, true);
  return new ProviderError("server", (err as Error)?.message ?? "Unknown OpenAI error", true);
}
