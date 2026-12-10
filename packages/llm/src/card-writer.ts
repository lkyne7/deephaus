import type { CardMix, GenerationStyle, QualityLevel, WebSource } from "@deephaus/shared";
import {
  requestJson,
  resolveGenerationModel,
  type GenerationKeys,
  type GenerationModel,
} from "./generation-models.js";
import { decodeEntitiesInMath, repairLatexEscapes } from "./generate.js";
import { CARD_QUALITY_RULES, MARKDOWN_LATEX_RULES, styleGuidanceBlock } from "./prompts.js";
import type { MedicalLearner } from "./medical-rules.js";
import { structureRules, subjectNotationRules, subjectRules } from "./subject-rules.js";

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

/** Most cards one audit call checks. */
export const CARD_AUDIT_MAX_CARDS = 40;

export interface WrittenCard {
  type: "basic" | "cloze";
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
  tags: string[];
  /** Cloze list cards whose blanks share one number, revealed one at a time in study. */
  one_by_one: boolean;
  /** The web page the card's facts come from, when it was written from web research. */
  source_url?: string | null;
  /** The sentence of the source text the card rests on, word for word, when it was written from one. */
  quote?: string | null;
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
  /** The deck's style guide: lasting instructions for every card in it. */
  styleGuide?: string | null;
}

export interface WriteCardsInput extends WriterBase {
  /** The deck's exam and region, for medical material. */
  learner?: MedicalLearner;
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
  /** True when the caller draws structure markers into pictures before saving. */
  structures?: boolean;
  /**
   * Web pages the facts in the instructions came from. Each card names the
   * one it relies on, so the deck can link back to it.
   */
  webSources?: WebSource[];
  /** The kind of card to write; each adds its own guidance. Plain recall when left out. */
  recipe?: CardRecipe;
  /** Cards the person liked: write in the same style, depth and format ("more like this"). */
  examples?: Array<Pick<WrittenCard, "type" | "front" | "back" | "cloze_text" | "extra">>;
  /** Things the person picked to cover (terms, objectives, topics): at least one card each. */
  items?: Array<{ label: string; detail?: string }>;
  /** The card types chosen in the deck's settings; the request can still ask for another. */
  cardTypes?: CardMix[];
}

/** Kinds of card the writer knows how to write beyond plain recall. */
export const CARD_RECIPES = ["application", "compare", "steps", "definitions", "vocab", "mnemonic", "exam", "table"] as const;
export type CardRecipe = (typeof CARD_RECIPES)[number];

const RECIPE_GUIDANCE: Record<CardRecipe, string> = {
  application: `Application cards: test whether the learner can use the fact, not just recite it. Write each card as a short scenario (a clinical vignette, a case, a "what happens if…" or "which would you choose and why" question) of two to four sentences that gives just enough detail to reach one defensible answer. The answer names the conclusion, then the one fact that decides it. Don't give the answer away in the scenario, and don't write plain definition questions.`,
  compare: `Compare-and-contrast cards: pick pairs or small sets of things learners mix up (similar names, similar presentations, opposite mechanisms). For each, write cards that ask for the one feature that tells them apart ("What distinguishes X from Y in …?", "Which of X or Y …?"), one distinguishing feature per card, and name both things in every question so the card stands alone.`,
  steps: `Step cards for worked examples and procedures: for each example, write one card per step. The front states the problem and the steps done so far, then asks "What is the next step?"; the back gives that step and its result in one line. Add a first card asking how to start (which formula or method applies, and why) and a last card asking for the final answer with units. Use LaTeX for every formula and number with units.`,
  definitions: `Definition cards: one card per term. Ask for the meaning with the term in the question ("What is …?", "Define …"), and answer in one short sentence in the source's own terms. Where a term is easier to recall the other way (a named sign, law or structure), ask for the term from its description instead. No card may define a term using the term itself.`,
  vocab: `Vocabulary cards for language learning. For each word or phrase, write a basic card with the word in the language being learned on the front and, on the back: its meaning, then on new lines its key grammar (gender and plural for nouns; infinitive and any irregular forms for verbs; case or preposition it takes) and one short, natural example sentence with its translation. When the request asks for both directions (or "reversed" cards), also write a second card with the meaning on the front and the word on the back. Tag each card with its part of speech.`,
  mnemonic: `Mnemonic cards: for each fact or list, give the learner a memory aid: an acronym whose letters are the items in order, a vivid image, a rhyme or a short story. Put the aid in the cloze card's extra field, or after the answer on a new line starting "Mnemonic:" on a basic card. Bold the cue letters. Only use a mnemonic that maps onto the facts exactly; never bend a fact to fit one.`,
  exam: `Exam-style cards: write questions the way the learner's exam asks them (the request describes the style), at the same depth and with the same wording habits, each still answerable from memory with one defensible answer. For a multiple-choice style, write the stem as the question and give the correct option with the one-line reason as the answer; don't list the wrong options.`,
  table: `Cards from a table or comparison: write one card per cell worth knowing ("What is the mechanism of drug A?"), always naming the row and the column in the question, plus contrast cards for the cells that differ between rows ("Which of A or B causes …?"). Don't ask for a whole row or column in one card.`,
};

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

/** The same shape, plus the web page each card relies on. */
export const WRITTEN_WEB_CARDS_SCHEMA = {
  ...WRITTEN_CARDS_SCHEMA,
  properties: {
    cards: {
      type: "array",
      items: {
        ...WRITTEN_CARDS_SCHEMA.properties.cards.items,
        properties: { ...WRITTEN_CARDS_SCHEMA.properties.cards.items.properties, source_url: nullableText },
        required: [...WRITTEN_CARDS_SCHEMA.properties.cards.items.required, "source_url"],
      },
    },
  },
};

/** The same shape, plus the source sentence each card rests on. */
function withField(schema: typeof WRITTEN_CARDS_SCHEMA, field: string) {
  return {
    ...schema,
    properties: {
      cards: {
        type: "array",
        items: {
          ...schema.properties.cards.items,
          properties: { ...schema.properties.cards.items.properties, [field]: nullableText },
          required: [...schema.properties.cards.items.required, field],
        },
      },
    },
  };
}

/** Whether `quote` appears in `text`, ignoring case, spacing and punctuation. */
export function quoteInText(quote: string, text: string): boolean {
  const flat = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const needle = flat(quote);
  return needle.length >= 12 && flat(text).includes(needle);
}

const CARD_FORMAT = `Card types:
- basic: a front (question) and a back (answer); cloze_text and extra are null.
- cloze: cloze_text with Anki deletions, {{c1::answer}} or {{c1::answer::hint}}, at least one; extra is optional notes shown with the answer, or null; front and back are null.
${MARKDOWN_LATEX_RULES}`;

export const WRITE_CARDS_SYSTEM = `You write flashcards for a spaced-repetition deck, following the request you are given.

- Write exactly the number of cards asked for. Only when source text is given and it doesn't support that many distinct cards, write fewer rather than padding.
- When source text is given, use only facts it states. Without source text, use well-established knowledge and nothing speculative.
- Don't repeat a card the deck already has (its existing questions are listed).
- Card type: write the card types the deck uses (given with the request) unless the request asks for a different type. With none given, use basic cards unless the request asks for cloze cards or a mix.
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
  return typeof value === "string" && value.trim() ? decodeEntitiesInMath(repairLatexEscapes(value).trim()) : null;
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
export function writeCardsSystem(
  style?: GenerationStyle | null,
  material?: string,
  structures = false,
  level?: QualityLevel,
  learner?: MedicalLearner,
): string {
  return `${WRITE_CARDS_SYSTEM}${subjectRules(material, level, learner)}${structures ? structureRules(material) : ""}${styleGuidanceBlock(style)}`;
}

/** Everything in a write request that shows what subject the cards are in. */
function writeMaterial(input: Pick<WriteCardsInput, "deckName" | "instructions" | "source" | "items">): string {
  return [
    input.deckName,
    input.instructions,
    ...(input.items ?? []).map((item) => `${item.label} ${item.detail ?? ""}`),
    input.source?.text,
  ]
    .filter(Boolean)
    .join("\n");
}

/** The deck's style guide, as a block the writer reads before the request. */
function styleGuideBlock(styleGuide?: string | null): string | null {
  const text = styleGuide?.trim();
  return text
    ? `Deck style guide (the learner's lasting instructions for this deck; follow them unless the request says otherwise):\n"""\n${text}\n"""`
    : null;
}

/** The deck's chosen card types, as the line the writer follows. */
function cardTypesLine(cardTypes?: CardMix[]): string | null {
  const types = new Set(cardTypes ?? []);
  if (types.has("basic") && types.has("cloze")) {
    return "Card types for this deck: a mix of basic and cloze cards. Use cloze where a sentence hides a key term well, basic for the rest.";
  }
  if (types.has("cloze")) return "Card types for this deck: cloze only. Write every card as a cloze card.";
  if (types.has("basic")) return "Card types for this deck: basic only. Write every card as a basic card.";
  return null;
}

export function buildWriteCardsUser(input: Omit<WriteCardsInput, keyof WriterBase | "style"> & { styleGuide?: string | null }): string {
  const parts = [
    `Deck: ${input.deckName}`,
    `Request: ${input.instructions.trim()}`,
    `Number of cards: ${input.count}`,
  ];
  const types = cardTypesLine(input.cardTypes);
  if (types) parts.push(types);
  const guide = styleGuideBlock(input.styleGuide);
  if (guide) parts.push(guide);
  if (input.webSources?.length) {
    parts.push(
      `The facts in the request come from these web pages. Use only facts the request states, and set each card's source_url to the page its facts come from (one of these URLs exactly), or null if none fits:\n${input.webSources
        .map((source) => `- ${source.title}: ${source.url}`)
        .join("\n")}`,
    );
  }
  if (input.recipe) parts.push(RECIPE_GUIDANCE[input.recipe]);
  if (input.items?.length) {
    parts.push(
      `Cover each of these (at least one card each, in this order):\n${input.items
        .map((item) => `- ${item.label}${item.detail?.trim() ? `: ${item.detail.trim()}` : ""}`)
        .join("\n")}`,
    );
  }
  if (input.examples?.length) {
    parts.push(
      `The learner liked these cards. Write the new ones in the same style: the same card type, length, depth, wording habits and formatting. They are examples of style, not content to repeat:\n${JSON.stringify(input.examples, null, 1)}`,
    );
  }
  if (input.deckTags?.length) parts.push(`Tags the deck already uses: ${input.deckTags.join(", ")}`);
  if (input.source && !input.webSources?.length) {
    parts.push(
      "For each card, set quote to the one sentence (or part of one) of the source text that the card's answer rests on, copied word for word, at most 40 words.",
    );
  }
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
    system: writeCardsSystem(input.style, writeMaterial(input), input.structures, input.level, input.learner),
    user: buildWriteCardsUser({ ...input, count }),
    schemaName: "flashcards",
    schema: input.webSources?.length
      ? WRITTEN_WEB_CARDS_SCHEMA
      : input.source
        ? withField(WRITTEN_CARDS_SCHEMA, "quote")
        : WRITTEN_CARDS_SCHEMA,
    temperature: 0.4,
    signal: input.signal,
  });
  if (response.error) return { cards: [], model, tokenUsage: response.tokenUsage, error: response.error };
  const raw = parseCards(response.content);
  if (!raw) return { cards: [], model, tokenUsage: response.tokenUsage, error: "The card writer returned no cards." };
  const allowedUrls = new Set((input.webSources ?? []).map((source) => source.url));
  const cards = raw.slice(0, count).flatMap((item): WrittenCard[] => {
    const card = item as Record<string, unknown>;
    // Only a page the agent actually found, never one the writer made up.
    const sourceUrl = typeof card.source_url === "string" && allowedUrls.has(card.source_url) ? card.source_url : null;
    const type = card.type === "cloze" ? "cloze" : "basic";
    const tags = Array.isArray(card.tags)
      ? (card.tags as unknown[]).filter((tag): tag is string => typeof tag === "string" && tag.trim() !== "").map((tag) => tag.trim()).slice(0, 5)
      : [];
    const written: WrittenCard =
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
        : { type, front: text(card.front), back: text(card.back), cloze_text: null, extra: null, tags, one_by_one: false };
    // Only a sentence that is really in the source, never one the writer paraphrased.
    const quote =
      input.source && typeof card.quote === "string" && quoteInText(card.quote, input.source.text)
        ? card.quote.trim().slice(0, 400)
        : null;
    return [{ ...written, ...(sourceUrl ? { source_url: sourceUrl } : {}), ...(quote ? { quote } : {}) }];
  });
  return { cards, model, tokenUsage: response.tokenUsage };
}

/** Rewrite existing cards with the quality level's model. Cards it leaves out are dropped. */
export async function rewriteCards(input: RewriteCardsInput): Promise<CardWriterResult<RewrittenCard>> {
  const model = resolveGenerationModel(input.level, input.keys, input.env);
  const given = input.cards.slice(0, CARD_WRITER_MAX_CARDS);
  const refs = new Set(given.map((card) => card.ref));
  const response = await requestJson(model, input.keys, {
    // Rewrites keep each card's facts and shape, so only the notation rules join.
    system: `${REWRITE_CARDS_SYSTEM}${subjectNotationRules(input.instructions, JSON.stringify(given))}`,
    user: [`Request: ${input.instructions.trim()}`, styleGuideBlock(input.styleGuide), `Cards:\n${JSON.stringify(given, null, 1)}`]
      .filter(Boolean)
      .join("\n\n"),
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

// --- Card audit ---------------------------------------------------------------

/** What can be wrong with a card, in the order the audit names them. */
export const CARD_ISSUE_KINDS = [
  "not-atomic",
  "ambiguous",
  "list",
  "too-long",
  "vague",
  "trivial",
  "unsupported",
  "inaccurate",
  "inconsistent",
  "formatting",
] as const;

/** Each kind of problem in a few plain words, for showing beside a card. */
export const CARD_ISSUE_LABELS: Record<CardIssueKind, string> = {
  "not-atomic": "More than one fact",
  ambiguous: "Ambiguous",
  list: "Asks for a list",
  "too-long": "Too long",
  vague: "Vague",
  trivial: "Too easy",
  unsupported: "Not in the source",
  inaccurate: "Inaccurate",
  inconsistent: "Inconsistent",
  formatting: "Formatting",
};

export type CardIssueKind = (typeof CARD_ISSUE_KINDS)[number];

export interface CardToAudit extends CardToRewrite {}

export interface CardAudit {
  ref: string;
  issues: Array<{ kind: CardIssueKind; note: string }>;
  /** One sentence on how to fix it; null when the card is fine. */
  fix: string | null;
  /** The card with its problems fixed, when fixes were asked for and one rewrite does it. */
  revised?: Pick<RewrittenCard, "front" | "back" | "cloze_text" | "extra"> | null;
  /** The cards to replace it with, when the fix is to split it. */
  split?: WrittenCard[];
  /** The words of the source passage that show the problem (or the right fact), when there is one. */
  evidence?: string | null;
}

export interface AuditCardsInput extends WriterBase {
  cards: CardToAudit[];
  /** What to look for this time, in the person's words (e.g. "check the facts"). */
  focus?: string;
  /** Also return each flagged card fixed (or split), ready to offer to the person. */
  proposeFixes?: boolean;
  /** How the deck writes things (its most used tags, spelling, units), for consistency checks. */
  conventions?: string;
}

export const CARD_AUDIT_SCHEMA = {
  type: "object",
  properties: {
    cards: {
      type: "array",
      items: {
        type: "object",
        properties: {
          ref: { type: "string" },
          issues: {
            type: "array",
            items: {
              type: "object",
              properties: {
                kind: { type: "string", enum: [...CARD_ISSUE_KINDS] },
                note: { type: "string" },
              },
              required: ["kind", "note"],
              additionalProperties: false,
            },
          },
          fix: nullableText,
        },
        required: ["ref", "issues", "fix"],
        additionalProperties: false,
      },
    },
  },
  required: ["cards"],
  additionalProperties: false,
};

export const AUDIT_CARDS_SYSTEM = `You review flashcards in a spaced-repetition deck and report the ones that would study badly. You don't rewrite them.

For each card, list its real problems, if any, using these kinds:
- not-atomic: tests more than one fact, so a half-right answer can't be graded.
- ambiguous: the question allows more than one right answer, or doesn't say what kind of answer it wants.
- list: asks for a list or enumeration that is hard to recall as one answer.
- too-long: the question or answer is much longer than it needs to be.
- vague: so general the answer can be guessed or isn't checkable.
- trivial: tests something too obvious to be worth reviewing, or gives the answer away in the question.
- unsupported: the card states something its source passage doesn't say (only when a source passage is given).
- inaccurate: the card states something that is wrong by well-established knowledge.
- inconsistent: the card writes a term, unit, spelling (UK or US) or format differently from the rest of the cards you were given or from the deck's conventions.
- formatting: broken cloze syntax, stray markup, or a cloze that hides nothing useful.

Rules:
- Return every card you were given, with its ref unchanged. A card with no real problems gets an empty issues list and fix null; most decent cards should pass.
- Each note is one short sentence specific to the card. fix is one sentence saying how to repair it (e.g. "Split into two cards: one for the mechanism, one for the side effect.").
- Flag inaccurate only when you are confident; say what the correct fact is in the note.
- Follow the reviewer's focus when one is given, and report only issues of that kind if it names one.`;

const AUDIT_FIX_RULES = `Fixes:
- For each card with problems, also return it fixed. When one rewrite fixes it, set revised to the card's four text fields: changed ones rewritten, the rest exactly as they were, same type. When the fix is to split it (more than one fact, or a list), leave revised null and put the two to five replacement cards in split, each testing one fact, together covering what the original did.
- A fix never adds facts the card or its source passage doesn't contain. For an inaccurate card, the fix states the correct fact.
- evidence: when the card has a source passage and the problem is about facts, the words of the passage (at most 30, copied exactly) that show what is right; otherwise null.
- Cards with no problems get revised null, an empty split and evidence null.

Card types:
- basic: a front (question) and a back (answer); cloze_text and extra are null.
- cloze: cloze_text with Anki deletions, {{c1::answer}}, at least one; extra is optional notes, or null; front and back are null.`;

const AUDIT_CARD_FIELDS = {
  type: "object",
  properties: { front: nullableText, back: nullableText, cloze_text: nullableText, extra: nullableText },
  required: ["front", "back", "cloze_text", "extra"],
  additionalProperties: false,
};

/** The audit's shape with each flagged card's fix. */
export const CARD_AUDIT_FIX_SCHEMA = {
  ...CARD_AUDIT_SCHEMA,
  properties: {
    cards: {
      type: "array",
      items: {
        ...CARD_AUDIT_SCHEMA.properties.cards.items,
        properties: {
          ...CARD_AUDIT_SCHEMA.properties.cards.items.properties,
          revised: { ...AUDIT_CARD_FIELDS, type: ["object", "null"] },
          split: {
            type: "array",
            items: {
              ...AUDIT_CARD_FIELDS,
              properties: { type: { type: "string", enum: ["basic", "cloze"] }, ...AUDIT_CARD_FIELDS.properties },
              required: ["type", ...AUDIT_CARD_FIELDS.required],
            },
          },
          evidence: nullableText,
        },
        required: [...CARD_AUDIT_SCHEMA.properties.cards.items.required, "revised", "split", "evidence"],
      },
    },
  },
};

/** Cards a split or restructure returned, kept only when each is a whole card. */
export function wholeCards(raw: unknown): WrittenCard[] {
  if (!Array.isArray(raw)) return [];
  return (raw as Array<Record<string, unknown>>).slice(0, 6).flatMap((card): WrittenCard[] => {
    if (card?.type === "cloze") {
      const cloze = text(card.cloze_text);
      return cloze && /\{\{c\d+::[\s\S]+?\}\}/.test(cloze)
        ? [{ type: "cloze", front: null, back: null, cloze_text: cloze, extra: text(card.extra), tags: [], one_by_one: false }]
        : [];
    }
    const front = text(card?.front);
    const back = text(card?.back);
    return front && back ? [{ type: "basic", front, back, cloze_text: null, extra: null, tags: [], one_by_one: false }] : [];
  });
}

/** Check cards against the quality rules (and their source passages) with the quality level's model. */
export async function auditCards(input: AuditCardsInput): Promise<CardWriterResult<CardAudit>> {
  const model = resolveGenerationModel(input.level, input.keys, input.env);
  const given = input.cards.slice(0, CARD_AUDIT_MAX_CARDS);
  const refs = new Set(given.map((card) => card.ref));
  const response = await requestJson(model, input.keys, {
    system: `${AUDIT_CARDS_SYSTEM}${input.proposeFixes ? `\n\n${AUDIT_FIX_RULES}\n${MARKDOWN_LATEX_RULES}` : ""}\n\n${CARD_QUALITY_RULES}${
      input.proposeFixes ? subjectNotationRules(JSON.stringify(given)) : ""
    }`,
    user: [
      input.focus?.trim() ? `Reviewer's focus: ${input.focus.trim()}` : null,
      input.conventions?.trim() ? `Deck conventions:\n${input.conventions.trim()}` : null,
      styleGuideBlock(input.styleGuide),
      `Cards:\n${JSON.stringify(given, null, 1)}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    schemaName: "card_audit",
    schema: input.proposeFixes ? CARD_AUDIT_FIX_SCHEMA : CARD_AUDIT_SCHEMA,
    temperature: 0.2,
    signal: input.signal,
  });
  if (response.error) return { cards: [], model, tokenUsage: response.tokenUsage, error: response.error };
  const raw = parseCards(response.content);
  if (!raw) return { cards: [], model, tokenUsage: response.tokenUsage, error: "The checker returned no verdicts." };
  const kinds = new Set<string>(CARD_ISSUE_KINDS);
  const seen = new Set<string>();
  const cards = raw.flatMap((item): CardAudit[] => {
    const card = item as Record<string, unknown>;
    const ref = typeof card.ref === "string" ? card.ref : "";
    if (!refs.has(ref) || seen.has(ref)) return [];
    seen.add(ref);
    const issues = Array.isArray(card.issues)
      ? (card.issues as Array<Record<string, unknown>>).flatMap((issue) =>
          typeof issue?.kind === "string" && kinds.has(issue.kind) && typeof issue.note === "string" && issue.note.trim()
            ? [{ kind: issue.kind as CardIssueKind, note: issue.note.trim() }]
            : [],
        )
      : [];
    const verdict: CardAudit = { ref, issues, fix: issues.length ? text(card.fix) : null };
    if (input.proposeFixes && issues.length) {
      const split = wholeCards(card.split);
      const revised = card.revised && typeof card.revised === "object" ? (card.revised as Record<string, unknown>) : null;
      if (split.length >= 2) verdict.split = split;
      else if (revised) {
        verdict.revised = {
          front: text(revised.front),
          back: text(revised.back),
          cloze_text: text(revised.cloze_text),
          extra: text(revised.extra),
        };
      }
      verdict.evidence = text(card.evidence);
    }
    return [verdict];
  });
  return { cards, model, tokenUsage: response.tokenUsage };
}
