// Provider-independent model interface. Agents never import an SDK; they
// ask the ModelGateway for a role ("code_review", "visual_evaluation", …),
// and the gateway resolves provider + model from configuration.

export type ProviderId = "anthropic" | "openai" | "mock";

export interface ImageInput {
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  base64: string;
}

export interface StructuredSchema<T> {
  name: string;
  /** JSON Schema sent to the provider (objects need additionalProperties:false). */
  jsonSchema: Record<string, unknown>;
  /** Client-side validation — never trust the provider's conformance alone. */
  validate: (value: unknown) => T;
}

export interface ModelRequest<T = unknown> {
  system?: string;
  prompt: string;
  images?: ImageInput[];
  schema?: StructuredSchema<T>;
  maxOutputTokens: number;
  timeoutMs: number;
}

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

export interface ModelResponse<T = unknown> {
  provider: ProviderId;
  model: string;
  text: string;
  parsed?: T;
  usage: ModelUsage;
  stopReason: string;
  latencyMs: number;
}

export type ProviderErrorKind =
  | "unavailable" // not configured / no credentials
  | "auth"
  | "rate_limit"
  | "bad_request"
  | "timeout"
  | "server"
  | "refusal"
  | "invalid_output";

export class ProviderError extends Error {
  constructor(
    public readonly kind: ProviderErrorKind,
    message: string,
    /** Whether tokens may have been billed (drives budget reconciliation). */
    public readonly maybeBilled: boolean,
    public readonly usage?: ModelUsage,
  ) {
    super(message);
    this.name = "ProviderError";
  }

  get retryable(): boolean {
    return this.kind === "rate_limit" || this.kind === "timeout" || this.kind === "server";
  }
}

export interface ModelCapabilities {
  vision: boolean;
  structuredOutput: boolean;
}

export interface ModelProvider {
  readonly id: ProviderId;
  /** True when credentials are configured. Never makes a network call. */
  isConfigured(): boolean;
  capabilities(model: string): ModelCapabilities;
  generate<T>(model: string, request: ModelRequest<T>): Promise<ModelResponse<T>>;
}

/** Rough pre-flight token estimate used for budget reservation only. */
export function estimateInputTokens(request: ModelRequest): number {
  const chars = (request.system?.length ?? 0) + request.prompt.length + JSON.stringify(request.schema?.jsonSchema ?? {}).length;
  return Math.ceil(chars / 3) + (request.images?.length ?? 0) * 1_800;
}

export function parseStructured<T>(text: string, schema: StructuredSchema<T>, usage: ModelUsage): T {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ProviderError("invalid_output", `Model output for ${schema.name} is not valid JSON`, true, usage);
  }
  try {
    return schema.validate(raw);
  } catch (err) {
    throw new ProviderError(
      "invalid_output",
      `Model output failed ${schema.name} validation: ${(err as Error).message.slice(0, 300)}`,
      true,
      usage,
    );
  }
}
