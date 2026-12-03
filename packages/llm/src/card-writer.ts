import type { GenerationStyle, QualityLevel } from "@deephaus/shared";
import {
  requestJson,
  resolveGenerationModel,
  type GenerationKeys,
  type GenerationModel,
} from "./generation-models.js";
import { CARD_QUALITY_RULES, MARKDOWN_LATEX_RULES, styleGuidanceBlock } from "./prompts.js";

/**
 * The Create page assistant's card writer. The assistant itself runs on a
 * small, cheap model that works out what the person wants; whenever card text
 * has to be written or rewritten, it hands the job here, to the model behind
 * the person's quality level, the same one generation runs use. So the
 * quality picker means the same thing in chat as in a run, and each card is
 * priced the same way.
 */

/** Most cards one write or rewrite call takes; larger jobs are generation runs. */
export const CARD_WRITER_MAX_CARDS = 30;

export interface WrittenCard {
  type: "basic" | "cloze";
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  tags: string[];
  /** Cloze list cards whose blanks share one number, revealed one at a time in study. */
  one_by_one: boolean;
}

export interface CardToRewrite {
  /** Any id the caller can map back; returned unchanged. */
  ref: string;
  type: "basic" | "cloze" | "image-occlusion";
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  /** The source passage the card was made from, if known. */
  source_passage?: string | null;
}

export interface RewrittenCard {
  ref: string;
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
}

export interface CardWriterResult<T> {
  cards: T[];
  model: GenerationModel;
  tokenUsage: number;
  error?: string;
}

interface WriterBase {
  level: QualityLevel;
  keys: GenerationKeys;
  env?: Record<string, string | undefined>;
  /** Ends the model call early (the assistant's turn ran out of time); the result is then an error. */
  signal?: AbortSignal;
}

export interface WriteCardsInput extends WriterBase {
  deckName: string;
  /** What to write, in the assistant's words (carrying the person's request). */
  instructions: string;
  count: number;
  /** Text to write from; without it, cards come from well-established knowledge. */
  source?: { title: string; text: string };
  /** Questions already in the deck near this topic, so nothing is repeated. */
  existingQuestions?: string[];
  /** Tags the deck already uses, to reuse where they fit. */
  deckTags?: string[];
  /** What adaptive generation learned about the learner and the deck. */
  style?: GenerationStyle | null;
}

export interface RewriteCardsInput extends WriterBase {
  instructions: string;
  cards: CardToRewrite[];
}

const nullableText = { type: ["string", "null"] };

export const WRITTEN_CARDS_SCHEMA = {
  type: "object",
  properties: {
    cards: {
      type: "array",
      items: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["basic", "cloze"] },
          front: nullableText,
          back: nullableText,
          cloze_text: nullableText,
          extra: nullableText,
          tags: { type: "array", items: { type: "string" } },
          one_by_one: { type: "boolean" },
        },
        required: ["type", "front", "back", "cloze_text", "extra", "tags", "one_by_one"],
        additionalProperties: false,
      },
    },
  },
  required: ["cards"],
  additionalProperties: false,
};

export const REWRITTEN_CARDS_SCHEMA = {
  type: "object",
  properties: {
    cards: {
      type: "array",
      items: {
        type: "object",
        properties: {
          ref: { type: "string" },
          front: nullableText,
          back: nullableText,
          cloze_text: nullableText,
          extra: nullableText,
        },
        required: ["ref", "front", "back", "cloze_text", "extra"],
        additionalProperties: false,
      },
    },
  },
  required: ["cards"],
  additionalProperties: false,
};

const CARD_FORMAT = `Card types:
- basic: a front (question) and a back (answer); cloze_text and extra are null.
- cloze: cloze_text with Anki deletions, {{c1::answer}} or {{c1::answer::hint}}, at least one; extra is optional notes shown with the answer, or null; front and back are null.
${MARKDOWN_LATEX_RULES}`;

export const WRITE_CARDS_SYSTEM = `You write flashcards for a spaced-repetition deck, following the request you are given.

- Write exactly the number of cards asked for. Only when source text is given and it doesn't support that many distinct cards, write fewer rather than padding.
- When source text is given, use only facts it states. Without source text, use well-established knowledge and nothing speculative.
- Don't repeat a card the deck already has (its existing questions are listed).
- Use basic cards unless the request asks for cloze cards or a mix.
- One-by-one cards: only when the request asks for one-by-one cards (or lists revealed one item at a time), write each list or sequence as one cloze card with every item hidden under the same number, e.g. "Virchow's triad: {{c1::stasis}}, {{c1::endothelial injury}} and {{c1::hypercoagulability}}.", and set one_by_one to true. Use 2 to 8 items in the source's order. Otherwise set one_by_one to false.
- Give each card one to three tags. Reuse the deck's existing tags where they fit.

${CARD_FORMAT}

${CARD_QUALITY_RULES}`;

export const REWRITE_CARDS_SYSTEM = `You revise existing flashcards, following the request you are given.

- Return every card you were given, with its ref unchanged and all four text fields: changed ones rewritten, the rest exactly as they were.
- A card keeps its type: a basic card keeps a front and a back; a cloze card keeps at least one {{c1::…}} deletion. Image-occlusion cards only have a front (their title).
- Keep each card's facts unless the request says to change them, and don't add facts that the card or its source passage doesn't support.
- Change only what the request asks for. Apply the quality rules below as far as the request allows; don't split or merge cards.

${CARD_FORMAT}

${CARD_QUALITY_RULES}`;

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Whether some cloze number hides two or more items: only then is one by one worth anything. */
function hasSharedNumber(clozeText: string | null): boolean {
  if (!clozeText) return false;
  const seen = new Set<string>();
  for (const match of clozeText.matchAll(/\{\{c(\d+)::/g)) {
    if (seen.has(match[1])) return true;
    seen.add(match[1]);
  }
  return false;
}

function parseCards(content: string | undefined): unknown[] | null {
  if (!content) return null;
  try {
    const parsed = JSON.parse(content) as { cards?: unknown };
    return Array.isArray(parsed.cards) ? parsed.cards : null;
  } catch {
    return null;
  }
}

/**
 * The writer's rules, with the learned style appended. In chat the request is
 * what the person asked for this time, so it outranks the learned style the
 * same way a run's instructions do.
 */
export function writeCardsSystem(style?: GenerationStyle | null): string {
  return `${WRITE_CARDS_SYSTEM}${styleGuidanceBlock(style)}`;
}

export function buildWriteCardsUser(input: Omit<WriteCardsInput, keyof WriterBase | "style">): string {
  const parts = [
    `Deck: ${input.deckName}`,
    `Request: ${input.instructions.trim()}`,
    `Number of cards: ${input.count}`,
  ];
  if (input.deckTags?.length) parts.push(`Tags the deck already uses: ${input.deckTags.join(", ")}`);
  if (input.existingQuestions?.length) {
    parts.push(`Cards the deck already has on this topic (don't repeat them):\n${input.existingQuestions.map((q) => `- ${q}`).join("\n")}`);
  }
  if (input.source) parts.push(`Source text, from ${input.source.title}:\n<source>\n${input.source.text}\n</source>`);
  return parts.join("\n\n");
}

/** Write new cards with the quality level's model. */
export async function writeCards(input: WriteCardsInput): Promise<CardWriterResult<WrittenCard>> {
  const model = resolveGenerationModel(input.level, input.keys, input.env);
  const count = Math.max(1, Math.min(CARD_WRITER_MAX_CARDS, Math.round(input.count)));
  const response = await requestJson(model, input.keys, {
    system: writeCardsSystem(input.style),
    user: buildWriteCardsUser({ ...input, count }),
    schemaName: "flashcards",
    schema: WRITTEN_CARDS_SCHEMA,
    temperature: 0.4,
    signal: input.signal,
  });
  if (response.error) return { cards: [], model, tokenUsage: response.tokenUsage, error: response.error };
  const raw = parseCards(response.content);
  if (!raw) return { cards: [], model, tokenUsage: response.tokenUsage, error: "The card writer returned no cards." };
  const cards = raw.slice(0, count).flatMap((item): WrittenCard[] => {
    const card = item as Record<string, unknown>;
    const type = card.type === "cloze" ? "cloze" : "basic";
    const tags = Array.isArray(card.tags)
      ? (card.tags as unknown[]).filter((tag): tag is string => typeof tag === "string" && tag.trim() !== "").map((tag) => tag.trim()).slice(0, 5)
      : [];
    return [
      type === "cloze"
        ? {
            type,
            front: null,
            back: null,
            cloze_text: text(card.cloze_text),
            extra: text(card.extra),
            tags,
            one_by_one: hasSharedNumber(text(card.cloze_text)) && card.one_by_one === true,
          }
        : { type, front: text(card.front), back: text(card.back), cloze_text: null, extra: null, tags, one_by_one: false },
    ];
  });
  return { cards, model, tokenUsage: response.tokenUsage };
}

/** Rewrite existing cards with the quality level's model. Cards it leaves out are dropped. */
export async function rewriteCards(input: RewriteCardsInput): Promise<CardWriterResult<RewrittenCard>> {
  const model = resolveGenerationModel(input.level, input.keys, input.env);
  const given = input.cards.slice(0, CARD_WRITER_MAX_CARDS);
  const refs = new Set(given.map((card) => card.ref));
  const response = await requestJson(model, input.keys, {
    system: REWRITE_CARDS_SYSTEM,
    user: `Request: ${input.instructions.trim()}\n\nCards:\n${JSON.stringify(given, null, 1)}`,
    schemaName: "revised_flashcards",
    schema: REWRITTEN_CARDS_SCHEMA,
    temperature: 0.3,
    signal: input.signal,
  });
  if (response.error) return { cards: [], model, tokenUsage: response.tokenUsage, error: response.error };
  const raw = parseCards(response.content);
  if (!raw) return { cards: [], model, tokenUsage: response.tokenUsage, error: "The card writer returned no cards." };
  const seen = new Set<string>();
  const cards = raw.flatMap((item): RewrittenCard[] => {
    const card = item as Record<string, unknown>;
    const ref = typeof card.ref === "string" ? card.ref : "";
    if (!refs.has(ref) || seen.has(ref)) return [];
    seen.add(ref);
    return [{ ref, front: text(card.front), back: text(card.back), cloze_text: text(card.cloze_text), extra: text(card.extra) }];
  });
  return { cards, model, tokenUsage: response.tokenUsage };
}
