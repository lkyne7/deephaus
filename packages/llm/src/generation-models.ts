import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import type { QualityLevel } from "@deephaus/shared";

export type GenerationProvider = "openai" | "anthropic";

/** One model setting: which provider, which model, and how hard it reasons. */
export interface GenerationModel {
  provider: GenerationProvider;
  model: string;
  /** Reasoning effort; omitted runs the model's default. */
  effort?: string;
}

/**
 * The model behind each quality level. Users only ever see the level.
 *
 * From blind two-judge grading (Claude Opus 5.5 and GPT-6.x Sol) using
 * packages/llm/scripts/grade-cards.ts. The latest round (2026-12-07) graded
 * 1,585 cards from two medical textbooks, Guyton and Rosen's:
 * - low: GPT-6 Luna, medium effort: 69.5 at $0.94 a book. Haiku 5.5 at low
 *   effort scored 71.1 at $1.01, inside the same confidence interval, and
 *   Luna at high effort 68.8. Luna keeps every level on OpenAI, so each Claude
 *   model can back one up. Terra at low effort scored 74.0 but costs about
 *   four times as much.
 * - medium: GPT-6.1 Terra, medium effort: 77.5 at $6.05 a book, against
 *   Sonnet 5.5 at 69.0 to 69.4 for about $13.50.
 * - high: GPT-6.2 Sol, medium effort: 80.7 with 10% broken cards at $8.95 a
 *   book. It replaced Opus 5.5 at low effort, which scored 73.8 with 30%
 *   broken cards at $32. Both judges scored Sol about 80, while they split on
 *   Opus (88 and 59). GPT-6.2 Astra (82.6, $30) and Fable 5.2 (77.5, $58)
 *   cost far more for no clear gain. Opus writes about twice as many cards,
 *   so it covers more of each passage; Sol writes fewer, cleaner ones.
 */
export const GENERATION_MODELS: Record<QualityLevel, GenerationModel> = {
  low: { provider: "openai", model: "gpt-6-luna", effort: "medium" },
  medium: { provider: "openai", model: "gpt-6.1-terra", effort: "medium" },
  high: { provider: "openai", model: "gpt-6.2-sol", effort: "medium" },
};

/**
 * The model from the other provider that stands in for each model at the same
 * tier. It runs when the server has no key for the first model's provider,
 * and when a request fails outright (after the SDK's own retries).
 */
export const BACKUP_MODELS: Readonly<Record<string, GenerationModel>> = {
  "claude-haiku-5-5": { provider: "openai", model: "gpt-6-luna", effort: "high" },
  "claude-sonnet-5-5": { provider: "openai", model: "gpt-6.1-terra", effort: "medium" },
  "claude-opus-5-5": { provider: "openai", model: "gpt-6.2-sol", effort: "medium" },
  "gpt-6-luna": { provider: "anthropic", model: "claude-haiku-5-5", effort: "low" },
  "gpt-6.1-terra": { provider: "anthropic", model: "claude-sonnet-5-5", effort: "low" },
  "gpt-6.2-sol": { provider: "anthropic", model: "claude-opus-5-5", effort: "low" },
};

/** The backup for a model; a model without its own entry gets the other provider's middle tier. */
export function backupModel(model: GenerationModel): GenerationModel {
  return (
    BACKUP_MODELS[model.model] ??
    BACKUP_MODELS[model.provider === "anthropic" ? "claude-sonnet-5-5" : "gpt-6.1-terra"]!
  );
}

export function hasProviderKey(model: GenerationModel, keys: GenerationKeys): boolean {
  return Boolean(model.provider === "anthropic" ? keys.anthropicApiKey : keys.openaiApiKey);
}

/** `openai:gpt-6-luna@medium` or `anthropic:claude-opus-5-5@low`. */
export function parseGenerationModel(raw: string | undefined): GenerationModel | undefined {
  const match = raw?.trim().match(/^(openai|anthropic):([\w.-]+)(?:@(\w+))?$/);
  if (!match) return undefined;
  return { provider: match[1] as GenerationProvider, model: match[2]!, effort: match[3] };
}

export interface GenerationKeys {
  openaiApiKey?: string;
  anthropicApiKey?: string;
}

/**
 * The model for a level. `GENERATION_MODEL_<LEVEL>` (for example
 * `GENERATION_MODEL_HIGH=anthropic:claude-opus-5-5@low`) overrides the
 * default, and a level runs on its backup when there is no key for its provider.
 */
export function resolveGenerationModel(
  level: QualityLevel,
  keys: GenerationKeys,
  env: Record<string, string | undefined> = process.env,
): GenerationModel {
  const chosen = parseGenerationModel(env[`GENERATION_MODEL_${level.toUpperCase()}`]) ?? GENERATION_MODELS[level];
  return withAvailableKey(chosen, keys);
}

/** The model itself, or its backup when only the backup's provider has a key. */
export function withAvailableKey(model: GenerationModel, keys: GenerationKeys): GenerationModel {
  if (hasProviderKey(model, keys)) return model;
  const backup = backupModel(model);
  return hasProviderKey(backup, keys) ? backup : model;
}

/**
 * Claude's structured outputs take `anyOf` where OpenAI accepts `type: [..., "null"]`.
 * Whatever else describes the value (`properties`, `required`, `items`, ...) moves
 * into the branch for its type: Claude rejects those keywords beside an `anyOf`,
 * so a nullable object left as `{ properties, anyOf }` fails the whole request.
 */
export function toAnthropicSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toAnthropicSchema);
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) out[key] = toAnthropicSchema(value);
  if (Array.isArray(out.type)) {
    const { type, ...rest } = out;
    return {
      anyOf: (type as string[]).map((name) => (name === "null" ? { type: "null" } : { type: name, ...rest })),
    };
  }
  return out;
}

/** Models that accept Anthropic's server-side refusal fallback. */
const SERVER_FALLBACK_MODEL = /^claude-(opus-5-5|sonnet-5-5|fable-5-1|fable-5-2)$/;

export interface JsonRequest {
  system: string;
  user: string;
  schemaName: string;
  schema: Record<string, unknown>;
  /** Sent to OpenAI models that run without a reasoning effort. */
  temperature?: number;
  /** Images sent ahead of the user text, for vision requests. */
  images?: JsonRequestImage[];
  /** Output cap; defaults to 32,000 on Claude. */
  maxTokens?: number;
  /** Ends the request early; it then comes back as an error, like any other failure. */
  signal?: AbortSignal;
}

export interface JsonRequestImage {
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  /** Base64 without a data: prefix. */
  data: string;
}

export interface JsonResponse {
  content?: string;
  tokenUsage: number;
  error?: string;
  /** The model that answered: the backup when the first model failed. */
  servedBy?: GenerationModel;
}

/**
 * One structured-output request to the provider behind `model`. When the
 * request fails outright (an outage, or retries used up) and there is a key
 * for the other provider, it runs once more on the model's backup. A refusal
 * or a cut-off answer is the model's own result and is not retried.
 */
export async function requestJson(
  model: GenerationModel,
  keys: GenerationKeys,
  request: JsonRequest,
): Promise<JsonResponse> {
  const first = await requestOnce(model, keys, request);
  const backup = backupModel(model);
  if (!first.failed || !hasProviderKey(backup, keys) || request.signal?.aborted) return first.response;
  console.warn(`[llm] ${model.model} failed (${first.response.error}); retrying on ${backup.model}`);
  const second = await requestOnce(backup, keys, request);
  return { ...second.response, tokenUsage: first.response.tokenUsage + second.response.tokenUsage };
}

async function requestOnce(
  model: GenerationModel,
  keys: GenerationKeys,
  request: JsonRequest,
): Promise<{ response: JsonResponse; failed: boolean }> {
  try {
    const response =
      model.provider === "anthropic"
        ? await requestAnthropic(model, keys.anthropicApiKey!, request)
        : await requestOpenAI(model, keys.openaiApiKey!, request);
    return { response: { ...response, servedBy: model }, failed: false };
  } catch (error) {
    return {
      response: {
        tokenUsage: 0,
        error: error instanceof Error ? error.message : `${model.provider} request failed`,
        servedBy: model,
      },
      failed: true,
    };
  }
}

async function requestOpenAI(model: GenerationModel, apiKey: string, request: JsonRequest): Promise<JsonResponse> {
  const client = new OpenAI({ apiKey });
  const response = await client.chat.completions.create({
    model: model.model,
    // Reasoning runs reject `temperature`, so it only goes to plain runs.
    ...(model.effort
      ? { reasoning_effort: model.effort as OpenAI.ReasoningEffort }
      : request.temperature !== undefined
        ? { temperature: request.temperature }
        : {}),
    response_format: {
      type: "json_schema",
      json_schema: { name: request.schemaName, strict: true, schema: request.schema },
    },
    messages: [
      { role: "system", content: request.system },
      {
        role: "user",
        content: request.images?.length
          ? [
              ...request.images.map((image) => ({
                type: "image_url" as const,
                image_url: { url: `data:${image.mediaType};base64,${image.data}`, detail: "high" as const },
              })),
              { type: "text" as const, text: request.user },
            ]
          : request.user,
      },
    ],
  }, { signal: request.signal });
  return {
    content: response.choices[0]?.message?.content ?? undefined,
    tokenUsage: response.usage?.total_tokens ?? 0,
  };
}

async function requestAnthropic(model: GenerationModel, apiKey: string, request: JsonRequest): Promise<JsonResponse> {
  const client = new Anthropic({ apiKey });
  const serverFallback = SERVER_FALLBACK_MODEL.test(model.model);
  const response = await client.beta.messages
    .stream({
      model: model.model,
      max_tokens: request.maxTokens ?? 32000,
      // The rules prompt repeats on every chunk of a run, so cache it.
      system: [{ type: "text", text: request.system, cache_control: { type: "ephemeral" } }],
      messages: [
        {
          role: "user",
          content: request.images?.length
            ? [
                ...request.images.map((image) => ({
                  type: "image" as const,
                  source: { type: "base64" as const, media_type: image.mediaType, data: image.data },
                })),
                { type: "text" as const, text: request.user },
              ]
            : request.user,
        },
      ],
      output_config: {
        format: { type: "json_schema", schema: toAnthropicSchema(request.schema) as Record<string, unknown> },
        ...(model.effort ? { effort: model.effort as Anthropic.Beta.BetaOutputConfig["effort"] } : {}),
      },
      // A declined request reruns on the model's default fallback instead of failing the chunk.
      ...(serverFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
    }, { signal: request.signal })
    .finalMessage();
  const usage = response.usage;
  const tokenUsage =
    usage.input_tokens +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0) +
    usage.output_tokens;
  if (response.stop_reason === "refusal") return { tokenUsage, error: "The model declined this material." };
  if (response.stop_reason === "max_tokens") return { tokenUsage, error: "The model ran out of room before finishing." };
  const content = response.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
  return { content: content || undefined, tokenUsage };
}
