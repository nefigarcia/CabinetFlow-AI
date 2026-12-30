import Anthropic from "@anthropic-ai/sdk";
import {
  ProviderError,
  parseStructured,
  type ModelCapabilities,
  type ModelProvider,
  type ModelRequest,
  type ModelResponse,
} from "./types.js";

// Anthropic adapter (official @anthropic-ai/sdk). Structured output uses
// `output_config.format` with a JSON schema; the result is still validated
// client-side. `stop_reason` is checked before content is trusted.

export class AnthropicProvider implements ModelProvider {
  readonly id = "anthropic" as const;
  private client: Anthropic | null = null;

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  isConfigured(): boolean {
    return Boolean(this.env.SF_ANTHROPIC_API_KEY?.trim());
  }

  capabilities(model: string): ModelCapabilities {
    // All current Claude models accept images; structured output is
    // supported on the current generation (Opus 5 / Sonnet 5 / Haiku 4.5+).
    return { vision: true, structuredOutput: /^claude-/.test(model) };
  }

  private getClient(timeoutMs: number): Anthropic {
    // A dedicated factory key (SF_ANTHROPIC_API_KEY) — never the product's.
    this.client ??= new Anthropic({ apiKey: this.env.SF_ANTHROPIC_API_KEY, maxRetries: 2 });
    return timeoutMs ? this.client.withOptions({ timeout: timeoutMs }) : this.client;
  }

  async generate<T>(model: string, req: ModelRequest<T>): Promise<ModelResponse<T>> {
    if (!this.isConfigured()) throw new ProviderError("unavailable", "SF_ANTHROPIC_API_KEY is not set", false);
    const started = Date.now();
    const content: Anthropic.ContentBlockParam[] = [
      ...(req.images ?? []).map(
        (img): Anthropic.ImageBlockParam => ({
          type: "image",
          source: { type: "base64", media_type: img.mediaType, data: img.base64 },
        }),
      ),
      { type: "text", text: req.prompt },
    ];

    let response: Anthropic.Message;
    try {
      response = await this.getClient(req.timeoutMs).messages.create({
        model,
        max_tokens: req.maxOutputTokens,
        ...(req.system ? { system: req.system } : {}),
        messages: [{ role: "user", content }],
        ...(req.schema ? { output_config: { format: { type: "json_schema", schema: req.schema.jsonSchema } } } : {}),
      });
    } catch (err) {
      throw mapAnthropicError(err);
    }

    const usage = {
      inputTokens: response.usage.input_tokens + (response.usage.cache_read_input_tokens ?? 0),
      outputTokens: response.usage.output_tokens,
      cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
    };
    if (response.stop_reason === "refusal") {
      throw new ProviderError("refusal", "Model declined the request", true, usage);
    }
    if (response.stop_reason === "max_tokens") {
      throw new ProviderError("invalid_output", "Output truncated at max_tokens", true, usage);
    }
    const text = response.content
      .map((b) => (b.type === "text" ? b.text : ""))
      .join("")
      .trim();

    return {
      provider: "anthropic",
      model: response.model,
      text,
      parsed: req.schema ? parseStructured(text, req.schema, usage) : undefined,
      usage,
      stopReason: response.stop_reason ?? "unknown",
      latencyMs: Date.now() - started,
    };
  }
}

function mapAnthropicError(err: unknown): ProviderError {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new ProviderError("auth", "Anthropic authentication failed", false);
  }
  if (err instanceof Anthropic.RateLimitError) return new ProviderError("rate_limit", "Anthropic rate limit", false);
  if (err instanceof Anthropic.BadRequestError || err instanceof Anthropic.NotFoundError) {
    return new ProviderError("bad_request", `Anthropic rejected the request: ${err.message.slice(0, 300)}`, false);
  }
  if (err instanceof Anthropic.APIConnectionTimeoutError) return new ProviderError("timeout", "Anthropic request timed out", true);
  if (err instanceof Anthropic.APIConnectionError) return new ProviderError("server", "Anthropic connection error", false);
  if (err instanceof Anthropic.APIError) return new ProviderError("server", `Anthropic API error ${err.status}`, true);
  return new ProviderError("server", (err as Error)?.message ?? "Unknown Anthropic error", true);
}
