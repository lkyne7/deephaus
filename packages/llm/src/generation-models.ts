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
 * packages/llm/scripts/grade-cards.ts:
 * - low: Haiku 5.5, low effort, 78.9 at $0.23 per 1,000 cards (2026-11-08).
 * - medium: GPT-6.1 Terra, medium effort: 84.4 at $1.21 per 1,000 cards
 *   (2026-11-08). Re-graded on 2026-12-07 against Sonnet 5.5 on 519 cards
 *   from two medical textbooks: Terra @medium 77.7 (16% broken cards, $6.05
 *   a book), Terra @low 73.6, Sonnet @low 69.4 and @medium 69.0 (30% broken,
 *   more multi-fact and long-answer cards, about $13.50 a book).
 * - high: Opus 5.5, low effort, 86.3 at $4.39. Best overall, with the widest
 *   coverage of each passage's key concepts.
 * Nothing scored measurably above Opus at low effort: Opus at medium and high
 * effort scored 86.2 and 85.4, Fable 5.1 84.6 at $10.65 and GPT-6 Astra 82.9
 * at $12.73, so there is no level above high.
 */
export const GENERATION_MODELS: Record<QualityLevel, GenerationModel> = {
  low: { provider: "anthropic", model: "claude-haiku-5-5", effort: "low" },
  medium: { provider: "openai", model: "gpt-6.1-terra", effort: "medium" },
  high: { provider: "anthropic", model: "claude-opus-5-5", effort: "low" },
};

/**
 * The OpenAI model that stands in for each Claude model: the newest OpenAI
 * model at the same tier. It runs when the server has no Anthropic key, and
 * when a Claude request fails outright (after the SDK's own retries).
 */
export const OPENAI_BACKUPS: Readonly<Record<string, GenerationModel>> = {
  "claude-haiku-5-5": { provider: "openai", model: "gpt-6-luna", effort: "high" },
  "claude-sonnet-5-5": { provider: "openai", model: "gpt-6.1-terra", effort: "medium" },
  "claude-opus-5-5": { provider: "openai", model: "gpt-6.2-sol", effort: "medium" },
};

/** The OpenAI backup for a Claude model; a Claude model without its own entry gets Terra. */
export function openAIBackup(model: GenerationModel): GenerationModel | undefined {
  if (model.provider !== "anthropic") return undefined;
  return OPENAI_BACKUPS[model.model] ?? OPENAI_BACKUPS["claude-sonnet-5-5"];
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
 * `GENERATION_MODEL_HIGH=anthropic:claude-opus-5-5@medium`) overrides the
 * default, and a Claude level runs on its OpenAI backup when there is no Anthropic key.
 */
export function resolveGenerationModel(
  level: QualityLevel,
  keys: GenerationKeys,
  env: Record<string, string | undefined> = process.env,
): GenerationModel {
  const chosen = parseGenerationModel(env[`GENERATION_MODEL_${level.toUpperCase()}`]) ?? GENERATION_MODELS[level];
  if (chosen.provider === "anthropic" && !keys.anthropicApiKey) return openAIBackup(chosen)!;
  return chosen;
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
 * One structured-output request to the provider behind `model`. When a Claude
 * request fails outright (an outage, or retries used up) and there is an
 * OpenAI key, it runs once more on the model's OpenAI backup. A refusal or a
 * cut-off answer is the model's own result and is not retried.
 */
export async function requestJson(
  model: GenerationModel,
  keys: GenerationKeys,
  request: JsonRequest,
): Promise<JsonResponse> {
  const first = await requestOnce(model, keys, request);
  const backup = openAIBackup(model);
  if (!first.failed || !backup || !keys.openaiApiKey || request.signal?.aborted) return first.response;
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
