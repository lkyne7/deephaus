import {
  cardQuestionKey,
  deduplicateCards,
  generatedCardsResponseSchema,
  normalizeGeneratedTags,
  parseGenerationSettings,
  stripClozeHints,
  ensureClozeHints,
  type CardMix,
  type GeneratedCard,
  type GenerationSettings,
  type GenerationStyle,
  type TextChunk,
  MAX_CARDS_PER_JOB,
  DETAIL_LEVEL_CARDS_PER_1K,
  MAX_CLOZE_DELETIONS,
} from "@deephaus/shared";
import { buildSystemPrompt, buildUserPrompt, buildTopicSystemPrompt, buildTopicUserPrompt } from "./prompts.js";
import { requestJson, resolveGenerationModel, type GenerationModel } from "./generation-models.js";

export interface LlmConfig {
  apiKey: string;
  model?: string;
  /** Anthropic key; levels served by Claude fall back to OpenAI without it. */
  anthropicApiKey?: string;
}

/**
 * The model that writes this run's cards: an explicit OpenAI `config.model`
 * override, otherwise the one behind the run's quality level.
 */
export function generationModelFor(settings: GenerationSettings, config: LlmConfig): GenerationModel {
  if (config.model) return { provider: "openai", model: config.model };
  return resolveGenerationModel(parseGenerationSettings(settings).qualityLevel, {
    openaiApiKey: config.apiKey,
    anthropicApiKey: config.anthropicApiKey,
  });
}

async function requestCards(
  settings: GenerationSettings,
  config: LlmConfig,
  prompt: CardPrompt,
  temperature: number,
): Promise<{ content?: string; tokenUsage: number; error?: string }> {
  return requestJson(
    generationModelFor(settings, config),
    { openaiApiKey: config.apiKey, anthropicApiKey: config.anthropicApiKey },
    {
      system: prompt.system,
      user: prompt.user,
      schemaName: "flashcards",
      schema: GENERATED_CARDS_JSON_SCHEMA,
      temperature,
    },
  );
}

export interface GenerateFromChunksResult {
  cards: GeneratedCard[];
  tokenUsage: number;
  detail?: string;
  /** Chunks with a model call that failed (rate limit, timeout, refusal), so they have fewer cards or none. */
  failedChunks?: number;
}

/** Fix common model mistakes in Anki cloze syntax before validation. */
export function normalizeClozeText(raw: string): string {
  let text = raw.trim();
  // Single-colon typo: {{c1:term}} → {{c1::term}}
  text = text.replace(/\{\{c(\d+):(?![:\s])/gi, "{{c$1::");
  // Missing closing braces on simple deletions
  text = text.replace(/\{\{c(\d+)::([^}]+)\}(?!\})/g, "{{c$1::$2}}");
  return text;
}

/** Keep evidence quotes verbatim (only trim edges) so they match the source. */
function sanitizeSourceQuote(raw: string | null | undefined): string | undefined {
  const quote = raw?.trim();
  if (!quote) return undefined;
  return quote.length > 600 ? quote.slice(0, 600) : quote;
}

/**
 * A card the model marked one by one keeps the flag only when the run asked for
 * them and some number hides two or more items; anything else reveals as usual.
 */
export function keepsOneByOne(clozeText: string, allowed: boolean, marked: boolean | null | undefined): boolean {
  if (!allowed || marked !== true) return false;
  const counts = new Map<string, number>();
  for (const match of clozeText.matchAll(/\{\{c(\d+)::/g)) {
    const n = (counts.get(match[1]) ?? 0) + 1;
    if (n >= 2) return true;
    counts.set(match[1], n);
  }
  return false;
}

function sanitizeCard(
  card: GeneratedCard,
  requestedTypes: CardMix[],
  clozeHints: boolean,
  clozeOneByOne = false,
): GeneratedCard | null {
  if (card.type !== "basic" && card.type !== "cloze") return null;
  if (!requestedTypes.includes(card.type)) return null;

  const sourceQuote = sanitizeSourceQuote(card.sourceQuote);

  if (card.type === "basic") {
    if (!card.front?.trim() || !card.back?.trim()) return null;
    return {
      type: "basic",
      front: card.front.trim(),
      back: card.back.trim(),
      sourceQuote,
      tags: normalizeGeneratedTags(card.tags),
    };
  }

  let clozeText = normalizeClozeText(card.clozeText ?? "");
  clozeText = clozeHints ? ensureClozeHints(clozeText) : stripClozeHints(clozeText);
  if (!clozeText) return null;
  const clozeNumbers = [...clozeText.matchAll(/\{\{c(\d+)::/g)].map((m) =>
    Number(m[1]),
  );
  if (clozeNumbers.length === 0 || Math.max(...clozeNumbers) > MAX_CLOZE_DELETIONS) return null;

  return {
    type: "cloze",
    clozeText,
    extra: card.extra?.trim() || undefined,
    sourceQuote,
    tags: normalizeGeneratedTags(card.tags),
    ...(keepsOneByOne(clozeText, clozeOneByOne, card.oneByOne) ? { oneByOne: true } : {}),
  };
}

export interface GenerateChunkOptions {
  /** Restrict this call to a single card type (used for guaranteed multi-type mixes). */
  forceType?: CardMix;
  /** Scale the target card count for this call (e.g. when splitting across types). */
  cardCountScale?: number;
  /** Questions the deck already asks about this chunk. */
  avoid?: string[];
  /** What adaptive generation learned about the learner and the deck. */
  style?: GenerationStyle | null;
}

/** Shape every card model must answer with, in strict structured-output form. */
export const GENERATED_CARDS_JSON_SCHEMA = {
  type: "object",
  properties: {
    cards: {
      type: "array",
      items: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["basic", "cloze"] },
          front: { type: ["string", "null"] },
          back: { type: ["string", "null"] },
          clozeText: { type: ["string", "null"] },
          extra: { type: ["string", "null"] },
          sourceQuote: { type: ["string", "null"] },
          tags: {
            type: "array",
            items: { type: "string" },
          },
          oneByOne: { type: "boolean" },
        },
        required: ["type", "front", "back", "clozeText", "extra", "sourceQuote", "tags", "oneByOne"],
        additionalProperties: false,
      },
    },
  },
  required: ["cards"],
  additionalProperties: false,
};

export interface CardPrompt {
  system: string;
  user: string;
}

export function chunkCardPrompt(
  chunk: TextChunk,
  settings: GenerationSettings,
  opts: GenerateChunkOptions = {},
): CardPrompt {
  const { autoTags } = parseGenerationSettings(settings);
  return {
    system: buildSystemPrompt(settings, {
      forceType: opts.forceType,
      cardCountScale: opts.cardCountScale,
      style: opts.style,
    }),
    user: buildUserPrompt(chunk, { autoTags, avoid: opts.avoid }),
  };
}

export function topicCardPrompt(
  topic: string,
  settings: GenerationSettings,
  opts: GenerateChunkOptions = {},
): CardPrompt {
  const { autoTags } = parseGenerationSettings(settings);
  return {
    system: buildTopicSystemPrompt(settings, {
      forceType: opts.forceType,
      cardCountScale: opts.cardCountScale,
      style: opts.style,
    }),
    user: buildTopicUserPrompt(topic, { autoTags, avoid: opts.avoid }),
  };
}

/**
 * When the user asks for more than one text card type, models (especially
 * smaller ones) tend to collapse to a single type if left to "choose a mix".
 * To honor the selection we run one constrained pass per type and split the
 * per-1k card budget across them so the total still tracks the detail level.
 */
export function chunkGenerationPasses(
  chunks: TextChunk[],
  settings: GenerationSettings,
): GenerateChunkOptions[] {
  const requestedTypes = parseGenerationSettings(settings).cardTypes;
  const estimatedCards = chunks.reduce(
    (total, chunk) => total + chunk.text.split(/\s+/).filter(Boolean).length / 1000
      * DETAIL_LEVEL_CARDS_PER_1K[settings.detailLevel], 0,
  );
  const budgetScale = Math.min(1, MAX_CARDS_PER_JOB / Math.max(1, estimatedCards));
  return requestedTypes.length > 1
    ? requestedTypes.map((forceType) => ({
        forceType,
        cardCountScale: budgetScale / requestedTypes.length,
      }))
    : [{ cardCountScale: budgetScale }];
}

export function topicGenerationPasses(settings: GenerationSettings): GenerateChunkOptions[] {
  const requestedTypes = parseGenerationSettings(settings).cardTypes;
  return requestedTypes.length > 1
    ? requestedTypes.map((forceType) => ({
        forceType,
        cardCountScale: 1 / requestedTypes.length,
      }))
    : [{}];
}

/** Upper bound on avoid-list entries, so long decks cannot crowd out the source text. */
const MAX_AVOID_QUESTIONS = 40;

/**
 * A run with several card types makes one call per type, and those calls
 * otherwise test the same facts twice (once as a question, once as a cloze).
 * Each later pass is told what the earlier passes already asked.
 */
export function avoidWithEarlierPasses(
  avoid: string[] | undefined,
  earlierCards: GeneratedCard[],
): string[] | undefined {
  const questions = [...(avoid ?? []), ...earlierCards.map((card) => cardQuestionKey(card))]
    .filter(Boolean);
  return questions.length ? questions.slice(-MAX_AVOID_QUESTIONS) : undefined;
}

export interface ParsedCards {
  cards: GeneratedCard[];
  rejected: number;
  apiError?: string;
}

/** Validate a model's JSON answer and keep the cards this run asked for. */
export function parseCardsResponse(
  content: string,
  settings: GenerationSettings,
  opts: GenerateChunkOptions = {},
): ParsedCards {
  const normalized = parseGenerationSettings(settings);
  const requestedTypes = opts.forceType ? [opts.forceType] : normalized.cardTypes;

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(content);
  } catch {
    return { cards: [], rejected: 0, apiError: "Model returned invalid JSON." };
  }

  const parsed = generatedCardsResponseSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return {
      cards: [],
      rejected: 0,
      apiError: "Model response did not match the expected card schema.",
    };
  }

  const cards = parsed.data.cards
    .map((card) => sanitizeCard(card, requestedTypes, normalized.clozeHints, normalized.clozeOneByOne))
    .filter((c): c is GeneratedCard => c !== null);
  return { cards, rejected: parsed.data.cards.length - cards.length };
}

/** {@link parseCardsResponse}, with provenance so each card links back to its chunk. */
export function parseChunkCards(
  content: string,
  chunk: TextChunk,
  settings: GenerationSettings,
  opts: GenerateChunkOptions = {},
): ParsedCards {
  const parsed = parseCardsResponse(content, settings, opts);
  return {
    ...parsed,
    cards: parsed.cards.map((card) => ({
      ...card,
      sourceRef: chunk.sourceRef,
      chunkIndex: chunk.index,
    })),
  };
}

/** Hooks for handling cards as each chunk finishes, rather than at the end of the run. */
export interface ChunkRunHooks {
  /** Existing questions to steer away from, keyed by chunk index. */
  avoidByChunk?: ReadonlyMap<number, string[]>;
  onChunkCards?: (chunkIndex: number, cards: GeneratedCard[]) => Promise<void>;
  /** Checked before each chunk starts; true ends the run with what it has. */
  shouldStop?: () => Promise<boolean>;
  /** What adaptive generation learned about the learner and the deck. */
  style?: GenerationStyle | null;
}

export async function generateCardsFromChunk(
  chunk: TextChunk,
  settings: GenerationSettings,
  config: LlmConfig,
  opts: GenerateChunkOptions = {},
): Promise<{ cards: GeneratedCard[]; tokenUsage: number; rejected: number; apiError?: string }> {
  const prompt = chunkCardPrompt(chunk, settings, opts);
  const response = await requestCards(settings, config, prompt, 0.3);
  if (response.error) return { cards: [], tokenUsage: response.tokenUsage, rejected: 0, apiError: response.error };
  if (!response.content) return { cards: [], tokenUsage: response.tokenUsage, rejected: 0 };

  const parsed = parseChunkCards(response.content, chunk, settings, opts);
  return { ...parsed, tokenUsage: response.tokenUsage };
}

export async function generateCardsFromChunks(
  chunks: TextChunk[],
  settings: GenerationSettings,
  config: LlmConfig,
  onProgress?: (completed: number, total: number) => void,
  hooks: ChunkRunHooks = {},
): Promise<GenerateFromChunksResult> {
  const allCards: GeneratedCard[] = [];
  let tokenUsage = 0;
  let totalRejected = 0;
  let wrongTypeCount = 0;
  const apiErrors: string[] = [];
  let failedChunks = 0;

  const requestedLabel = parseGenerationSettings(settings).cardTypes.join(" / ");
  const passes = chunkGenerationPasses(chunks, settings);

  // Bound concurrent requests so a full book does not require one round trip
  // after another. Store results by input position to retain source order.
  const chunkResults: GeneratedCard[][] = Array.from({ length: chunks.length }, () => []);
  let cursor = 0;
  let completed = 0;
  async function generateNextChunk() {
    for (;;) {
      const index = cursor++;
      if (index >= chunks.length) return;
      if (await hooks.shouldStop?.()) return;
      const chunk = chunks[index]!;
      let chunkFailed = false;
      for (const pass of passes) {
        const { cards, tokenUsage: chunkTokens, rejected, apiError } =
          await generateCardsFromChunk(chunk, settings, config, {
            ...pass,
            avoid: avoidWithEarlierPasses(hooks.avoidByChunk?.get(chunk.index), chunkResults[index]!),
            style: hooks.style,
          });
        if (apiError) {
          apiErrors.push(apiError);
          chunkFailed = true;
        }
        wrongTypeCount += rejected;
        chunkResults[index]!.push(...cards);
        tokenUsage += chunkTokens;
      }
      if (chunkFailed) failedChunks += 1;
      await hooks.onChunkCards?.(chunk.index, deduplicateCards(chunkResults[index]!));
      completed += 1;
      onProgress?.(completed, chunks.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, chunks.length) }, generateNextChunk));
  for (const cards of chunkResults) allCards.push(...cards);

  const unique = deduplicateCards(allCards);
  // Keep coverage across the book when the model overshoots the target. Taking
  // a prefix (or stopping requests early) silently discards later chapters.
  const groups = new Map<number | undefined, GeneratedCard[]>();
  for (const card of unique) {
    const group = groups.get(card.chunkIndex) ?? [];
    group.push(card);
    groups.set(card.chunkIndex, group);
  }
  const allGroups = [...groups.values()];
  const coveredGroups = allGroups.length <= MAX_CARDS_PER_JOB ? allGroups
    : Array.from({ length: MAX_CARDS_PER_JOB }, (_, index) =>
        allGroups[Math.round(index * (allGroups.length - 1) / (MAX_CARDS_PER_JOB - 1))]!);
  const selected = new Set<GeneratedCard>();
  for (let round = 0; selected.size < Math.min(unique.length, MAX_CARDS_PER_JOB); round += 1) {
    for (const group of coveredGroups) {
      if (group[round]) selected.add(group[round]!);
      if (selected.size === MAX_CARDS_PER_JOB) break;
    }
  }
  const deduped = unique.filter((card) => selected.has(card));

  // A run that wrote cards still says how many chunks it lost, so a gap in
  // coverage isn't reported as a full run.
  if (deduped.length > 0) {
    return { cards: deduped, tokenUsage, ...(failedChunks > 0 ? { failedChunks } : {}) };
  }

  const detailParts: string[] = [];
  if (apiErrors.length > 0) {
    detailParts.push(apiErrors[0]!);
  } else if (wrongTypeCount > 0) {
    detailParts.push(
      `The model returned ${wrongTypeCount} card(s) that were the wrong type or invalid for ${requestedLabel}.`,
    );
  } else if (chunks.length > 0) {
    detailParts.push("Try a different card type or detail level.");
  }

  return {
    cards: [],
    tokenUsage,
    detail: detailParts.length > 0 ? detailParts.join(" ") : undefined,
    ...(failedChunks > 0 ? { failedChunks } : {}),
  };
}

async function generateTopicPass(
  topic: string,
  settings: GenerationSettings,
  config: LlmConfig,
  opts: GenerateChunkOptions,
): Promise<{ cards: GeneratedCard[]; tokenUsage: number; rejected: number; apiError?: string }> {
  const prompt = topicCardPrompt(topic, settings, opts);
  const response = await requestCards(settings, config, prompt, 0.4);
  if (response.error) return { cards: [], tokenUsage: response.tokenUsage, rejected: 0, apiError: response.error };
  if (!response.content) return { cards: [], tokenUsage: response.tokenUsage, rejected: 0 };

  const parsed = parseCardsResponse(response.content, settings, opts);
  return { ...parsed, tokenUsage: response.tokenUsage };
}

export async function generateCardsFromTopic(
  topic: string,
  settings: GenerationSettings,
  config: LlmConfig,
  opts: { style?: GenerationStyle | null } = {},
): Promise<GenerateFromChunksResult> {
  const trimmed = topic.trim();
  if (!trimmed) {
    return { cards: [], tokenUsage: 0, detail: "Topic is required." };
  }

  const requestedLabel = parseGenerationSettings(settings).cardTypes.join(" / ");
  const passes = topicGenerationPasses(settings);

  const allCards: GeneratedCard[] = [];
  let tokenUsage = 0;
  let wrongTypeCount = 0;
  const apiErrors: string[] = [];

  for (const pass of passes) {
    const { cards, tokenUsage: passTokens, rejected, apiError } = await generateTopicPass(
      trimmed,
      settings,
      config,
      { ...pass, avoid: avoidWithEarlierPasses(undefined, allCards), style: opts.style },
    );
    if (apiError) apiErrors.push(apiError);
    wrongTypeCount += rejected;
    allCards.push(...cards);
    tokenUsage += passTokens;
  }

  const deduped = deduplicateCards(allCards).slice(0, MAX_CARDS_PER_JOB);

  if (deduped.length > 0) {
    return { cards: deduped, tokenUsage };
  }

  const detailParts: string[] = [];
  if (apiErrors.length > 0) {
    detailParts.push(apiErrors[0]!);
  } else if (wrongTypeCount > 0) {
    detailParts.push(
      `The model returned ${wrongTypeCount} card(s) that were the wrong type or invalid for ${requestedLabel}.`,
    );
  } else {
    detailParts.push("Try a different topic, card type, or detail level.");
  }

  return {
    cards: [],
    tokenUsage,
    detail: detailParts.join(" "),
  };
}

export function createMockCards(sourceRef: string, cardMix: CardMix = "basic"): GeneratedCard[] {
  const tags = normalizeGeneratedTags(["DeepHaus", sourceRef]);
  if (cardMix === "basic") {
    return [
      {
        type: "basic",
        front: "What does DeepHaus generate?",
        back: "Anki flashcards from text and PDF sources.",
        tags,
      },
    ];
  }

  return [
    {
      type: "cloze",
      clozeText: "{{c1::DeepHaus}} converts study material into {{c2::Anki}} decks.",
      extra: "Generated from your source material.",
      tags,
    },
  ];
}
