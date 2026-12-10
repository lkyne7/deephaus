import {
  cardQuestionKey,
  deduplicateCards,
  generatedCardsResponseSchema,
  normalizeGeneratedTags,
  detailChoice,
  parseGenerationSettings,
  stripClozeHints,
  ensureClozeHints,
  type CardMix,
  type GeneratedCard,
  type GenerationSettings,
  type GenerationStyle,
  type TextChunk,
  MAX_CARDS_PER_JOB,
  cardTargetForText,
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

/**
 * How long one section's request may take. A section normally answers in
 * 10-20 s; without a limit a stalled request held a whole-book run at "almost
 * done" for the provider's own ten minutes.
 */
const SECTION_REQUEST_TIMEOUT_MS = 120_000;

type CardsResponse = { content?: string; tokenUsage: number; error?: string };

/**
 * Sends a request that must answer within `timeoutMs`, and once more if it
 * stalls. A request that fails for any other reason comes back as it is.
 *
 * `deadline` is the run's own time limit: a request it ends comes back
 * `paused`, which means "not written yet", not "failed".
 */
export async function requestWithStallRetry(
  send: (signal: AbortSignal) => Promise<CardsResponse>,
  timeoutMs: number,
  deadline?: AbortSignal,
): Promise<CardsResponse & { paused?: boolean }> {
  let tokenUsage = 0;
  const paused = () => ({ tokenUsage, error: "The run paused before this section was written.", paused: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (deadline?.aborted) return paused();
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await send(deadline ? AbortSignal.any([timeout, deadline]) : timeout);
    tokenUsage += response.tokenUsage;
    if (response.error && deadline?.aborted) return paused();
    if (!(response.error && timeout.aborted)) return { ...response, tokenUsage };
  }
  return { tokenUsage, error: "The model took too long on this section." };
}

async function requestCards(
  settings: GenerationSettings,
  config: LlmConfig,
  prompt: CardPrompt,
  temperature: number,
  timeoutMs?: number,
  deadline?: AbortSignal,
): Promise<CardsResponse & { paused?: boolean }> {
  const send = (signal?: AbortSignal) =>
    requestJson(
      generationModelFor(settings, config),
      { openaiApiKey: config.apiKey, anthropicApiKey: config.anthropicApiKey },
      {
        system: prompt.system,
        user: prompt.user,
        schemaName: "flashcards",
        schema: GENERATED_CARDS_JSON_SCHEMA,
        temperature,
        ...(signal ? { signal } : {}),
      },
    );
  return timeoutMs ? requestWithStallRetry(send, timeoutMs, deadline) : send();
}

export interface GenerateFromChunksResult {
  cards: GeneratedCard[];
  tokenUsage: number;
  detail?: string;
  /** Chunks with a model call that failed (rate limit, timeout, refusal), so they have fewer cards or none. */
  failedChunks?: number;
  /** Indices of those chunks, so a later run can write them again. */
  failed?: number[];
  /** Indices of chunks this call did not write: it was stopped or paused first. */
  unfinished?: number[];
}

/** Fix common model mistakes in Anki cloze syntax before validation. */
export function normalizeClozeText(raw: string): string {
  let text = raw.trim();
  // Single-colon typo: {{c1:term}} → {{c1::term}}
  text = text.replace(/\{\{c(\d+):(?![:\s])/gi, "{{c$1::");
  // Missing closing brace on a simple deletion: {{c1::term} → {{c1::term}}. An answer
  // with braces of its own ({{c1::\frac{dy}{dx}}}) is LaTeX and is left alone.
  text = text.replace(/\{\{c(\d+)::([^{}]+)\}(?!\})/g, "{{c$1::$2}}");
  return text;
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTER = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const HTML_ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&amp;": "&" };

/**
 * `$f''(c)&gt;0$` → `$f''(c)>0$`. Models (and OCR text they copy) sometimes
 * HTML-escape comparison signs, which KaTeX then shows as an error. Only text
 * inside `$…$`/`$$…$$` changes: elsewhere an entity may be meant literally.
 */
export function decodeEntitiesInMath(text: string): string {
  return text.replace(/\$\$[\s\S]+?\$\$|\$[^$\n]+\$/g, (math) =>
    math.replace(/&(?:lt|gt|amp);/g, (entity) => HTML_ENTITIES[entity] ?? entity),
  );
}

/**
 * TeX commands that start with n, without the n: what is left after `\nu` or
 * `\neq` has been read as a line break.
 */
const N_COMMAND_TAILS =
  "eq|abla|eg|otin|ot|leq|geq|less|gtr|mid|parallel|sim|cong|subseteq|supseteq|exists|rightarrow|leftarrow|Rightarrow|Leftarrow|earrow|warrow|atural|olimits|onumber|ormalsize|ewline";
/** The short ones (`\nu`, `\ne`, `\ni`) could also be a variable on a new line of a display formula. */
const LOST_N_COMMAND = new RegExp(`\\n(?=(?:${N_COMMAND_TAILS})(?![A-Za-z]))`, "g");
const LOST_N_COMMAND_INLINE = new RegExp(`\\n(?=(?:u|e|i|${N_COMMAND_TAILS})(?![A-Za-z]))`, "g");

/**
 * `\text`, `\frac`, `\beta`, `\rightleftharpoons` and `\nu` written with one
 * backslash inside a JSON string are read as a tab, form feed, backspace,
 * carriage return or line break followed by the rest of the name ("ext{rate}",
 * "rac{a}{b}", "ightleftharpoons"). Smaller models do this, most of all in
 * chemistry (`\rightleftharpoons`, `\text{rate}`, `\times 10^{-5}`). Put the
 * backslash back.
 *
 * A form feed or backspace is never meant in card text. A tab or line break
 * can be (indented code, a new paragraph), so those change only inside a
 * formula, and a line break only where the letters after it finish a TeX
 * command. An inline `$…$` formula never holds a real line break; a display
 * `$$…$$` one can, so there the one-letter endings are left alone.
 */
export function repairLatexEscapes(text: string): string {
  return restoreBareCommands(repairControlCharacters(text));
}

const FORMULA = /\$\$[\s\S]+?\$\$|\$(?!\$)[^$]+\$/g;
/** Commands that take braces and are never the product of single letters: "ce{", not "c·e·{". */
const BARE_COMMAND = /(?<![\\A-Za-z])(ce|pu|text|mathrm|frac|sqrt)\{/g;

/**
 * The cheapest model also drops the backslash outright, since "\c" and "\p"
 * are not JSON escapes at all: "$ce{NaBH4}$", "$pi$", "$Delta H$". KaTeX draws
 * those without complaint, as italic letters. Put the backslash back for the
 * commands that cannot be anything else.
 */
function restoreBareCommands(text: string): string {
  if (!text.includes("$")) return text;
  return text.replace(FORMULA, (math) =>
    math
      .replace(BARE_COMMAND, "\\$1{")
      .replace(/^\$pi\$$/, "$\\pi$")
      .replace(/(?<![\\A-Za-z])Delta(?= ?[A-Z])/g, "\\Delta"),
  );
}

function repairControlCharacters(text: string): string {
  // eslint-disable-next-line no-control-regex
  if (!/[\t\f\x08\r\n\x00\x1b]/.test(text)) return text;
  const out = text
    // The cheapest model sometimes puts a NUL or a terminal colour reset in front
    // of a command ("$<NUL>\ce{K+}$", "$<ESC>[0m\ce{AgBr}$"); the card is sound without it.
    // eslint-disable-next-line no-control-regex
    .replace(/\x00|\x1b\[[0-9;]*m/g, "")
    // "\fce{Cl-}" is "\ce{Cl-}" with one wrong escape letter; there is no \fce or \fpu.
    // eslint-disable-next-line no-control-regex
    .replace(/\f(?=(?:ce|pu)\{)/g, "\\")
    // eslint-disable-next-line no-control-regex
    .replace(/\f(?=[A-Za-z])/g, "\\f")
    // eslint-disable-next-line no-control-regex
    .replace(/\x08(?=[A-Za-z])/g, "\\b");
  if (!out.includes("$")) return out;
  return out.replace(FORMULA, (math) =>
    math
      .replace(/\t(?=[A-Za-z])/g, "\\t")
      .replace(/\r(?=[A-Za-z])/g, "\\r")
      .replace(math.startsWith("$$") ? LOST_N_COMMAND : LOST_N_COMMAND_INLINE, "\\n"),
  );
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
  card = {
    ...card,
    front: card.front && repairLatexEscapes(card.front),
    back: card.back && repairLatexEscapes(card.back),
    clozeText: card.clozeText && repairLatexEscapes(card.clozeText),
    extra: card.extra && repairLatexEscapes(card.extra),
  };
  // A control character (a model once answered "$\x1b[?]$") means garbled output.
  if ([card.front, card.back, card.clozeText, card.extra].some((field) => field && CONTROL_CHARACTER.test(field))) return null;

  const sourceQuote = sanitizeSourceQuote(card.sourceQuote);

  if (card.type === "basic") {
    if (!card.front?.trim() || !card.back?.trim()) return null;
    return {
      type: "basic",
      front: decodeEntitiesInMath(card.front.trim()),
      back: decodeEntitiesInMath(card.back.trim()),
      sourceQuote,
      tags: normalizeGeneratedTags(card.tags),
    };
  }

  let clozeText = decodeEntitiesInMath(normalizeClozeText(card.clozeText ?? ""));
  clozeText = clozeHints ? ensureClozeHints(clozeText) : stripClozeHints(clozeText);
  if (!clozeText) return null;
  const clozeNumbers = [...clozeText.matchAll(/\{\{c(\d+)::/g)].map((m) =>
    Number(m[1]),
  );
  if (clozeNumbers.length === 0 || Math.max(...clozeNumbers) > MAX_CLOZE_DELETIONS) return null;

  return {
    type: "cloze",
    clozeText,
    extra: decodeEntitiesInMath(card.extra?.trim() ?? "") || undefined,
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
  /** True when the caller draws structure markers into pictures before saving (organic chemistry). */
  structures?: boolean;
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
      structures: opts.structures,
      material: chunk.text,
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
      structures: opts.structures,
      material: topic,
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
    (total, chunk) => total + cardTargetForText(chunk.text, detailChoice(settings)), 0,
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
  /**
   * Checked before each chunk starts; true means this call's time is nearly
   * up. Chunks under way finish, the rest come back as `unfinished`.
   */
  shouldPause?: () => boolean;
  /** Ends requests still under way; their chunks come back as `unfinished` too. */
  deadline?: AbortSignal;
  /**
   * The card budget per chunk, when these chunks are one step of a longer
   * run: the budget is the whole run's, not this step's.
   */
  passes?: GenerateChunkOptions[];
  /** What adaptive generation learned about the learner and the deck. */
  style?: GenerationStyle | null;
  /** True when the caller draws structure markers into pictures before saving. */
  structures?: boolean;
}

export async function generateCardsFromChunk(
  chunk: TextChunk,
  settings: GenerationSettings,
  config: LlmConfig,
  opts: GenerateChunkOptions = {},
  deadline?: AbortSignal,
): Promise<{ cards: GeneratedCard[]; tokenUsage: number; rejected: number; apiError?: string; paused?: boolean }> {
  const prompt = chunkCardPrompt(chunk, settings, opts);
  const response = await requestCards(settings, config, prompt, 0.3, SECTION_REQUEST_TIMEOUT_MS, deadline);
  if (response.paused) return { cards: [], tokenUsage: response.tokenUsage, rejected: 0, paused: true };
  if (response.error) return { cards: [], tokenUsage: response.tokenUsage, rejected: 0, apiError: response.error };
  if (!response.content) return { cards: [], tokenUsage: response.tokenUsage, rejected: 0 };

  const parsed = parseChunkCards(response.content, chunk, settings, opts);
  return { ...parsed, tokenUsage: response.tokenUsage };
}

/** Sections written at once. Each is one model call, so this bounds the request rate. */
const DEFAULT_CHUNK_CONCURRENCY = 8;

function chunkConcurrency(env: Record<string, string | undefined> = process.env): number {
  const set = Number(env.GENERATION_CHUNK_CONCURRENCY);
  return Number.isInteger(set) && set >= 1 && set <= 16 ? set : DEFAULT_CHUNK_CONCURRENCY;
}

/**
 * At most `max` items, taken a round at a time from each group (a section's
 * cards, in order). Keeps coverage across a book when a run writes more than
 * its limit: taking a prefix would silently drop the later chapters.
 */
export function selectForCoverage<T>(groups: T[][], max: number): Set<T> {
  const selected = new Set<T>();
  if (max <= 0) return selected;
  const total = groups.reduce((count, group) => count + group.length, 0);
  // More groups than the limit: one item each from groups spaced through the list.
  const covered =
    groups.length <= max
      ? groups
      : max === 1
        ? [groups[0]!]
        : Array.from({ length: max }, (_, index) => groups[Math.round((index * (groups.length - 1)) / (max - 1))]!);
  const rounds = covered.reduce((most, group) => Math.max(most, group.length), 0);
  for (let round = 0; round < rounds && selected.size < Math.min(total, max); round += 1) {
    for (const group of covered) {
      if (round < group.length) selected.add(group[round]!);
      if (selected.size === max) break;
    }
  }
  return selected;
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
  const failed: number[] = [];

  const requestedLabel = parseGenerationSettings(settings).cardTypes.join(" / ");
  const passes = hooks.passes ?? chunkGenerationPasses(chunks, settings);

  // Bound concurrent requests so a full book does not require one round trip
  // after another. Store results by input position to retain source order.
  const chunkResults: GeneratedCard[][] = Array.from({ length: chunks.length }, () => []);
  let cursor = 0;
  let completed = 0;
  /** Positions written in full; the rest go back to the caller as unfinished. */
  const written = new Set<number>();
  async function generateNextChunk() {
    for (;;) {
      if (cursor >= chunks.length) return;
      if (hooks.deadline?.aborted || hooks.shouldPause?.() || (await hooks.shouldStop?.())) return;
      const index = cursor++;
      if (index >= chunks.length) return;
      const chunk = chunks[index]!;
      let chunkFailed = false;
      let chunkPaused = false;
      for (const pass of passes) {
        const { cards, tokenUsage: chunkTokens, rejected, apiError, paused } =
          await generateCardsFromChunk(
            chunk,
            settings,
            config,
            {
              ...pass,
              avoid: avoidWithEarlierPasses(hooks.avoidByChunk?.get(chunk.index), chunkResults[index]!),
              style: hooks.style,
              structures: hooks.structures,
            },
            hooks.deadline,
          );
        tokenUsage += chunkTokens;
        if (paused) {
          chunkPaused = true;
          break;
        }
        if (apiError) {
          apiErrors.push(apiError);
          chunkFailed = true;
        }
        wrongTypeCount += rejected;
        chunkResults[index]!.push(...cards);
      }
      if (chunkPaused) {
        // Written again from the start next time, so nothing half-done is kept.
        chunkResults[index] = [];
        return;
      }
      if (chunkFailed) {
        failedChunks += 1;
        failed.push(chunk.index);
      }
      await hooks.onChunkCards?.(chunk.index, deduplicateCards(chunkResults[index]!));
      written.add(index);
      completed += 1;
      onProgress?.(completed, chunks.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(chunkConcurrency(), chunks.length) }, generateNextChunk));
  for (const cards of chunkResults) allCards.push(...cards);
  const unfinished = chunks.filter((_, position) => !written.has(position)).map((chunk) => chunk.index);
  const leftOver = unfinished.length > 0 ? { unfinished } : {};

  const unique = deduplicateCards(allCards);
  // Keep coverage across the book when the model overshoots the target. Taking
  // a prefix (or stopping requests early) silently discards later chapters.
  const groups = new Map<number | undefined, GeneratedCard[]>();
  for (const card of unique) {
    const group = groups.get(card.chunkIndex) ?? [];
    group.push(card);
    groups.set(card.chunkIndex, group);
  }
  const selected = selectForCoverage([...groups.values()], MAX_CARDS_PER_JOB);
  const deduped = unique.filter((card) => selected.has(card));

  // A run that wrote cards still says how many chunks it lost, so a gap in
  // coverage isn't reported as a full run.
  if (deduped.length > 0) {
    return { cards: deduped, tokenUsage, ...(failedChunks > 0 ? { failedChunks, failed } : {}), ...leftOver };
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
    ...(failedChunks > 0 ? { failedChunks, failed } : {}),
    ...leftOver,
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
  opts: { style?: GenerationStyle | null; structures?: boolean } = {},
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
      { ...pass, avoid: avoidWithEarlierPasses(undefined, allCards), style: opts.style, structures: opts.structures },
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
