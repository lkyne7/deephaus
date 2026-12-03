import type { GenerationStyle, QualityLevel, WebSource } from "@deephaus/shared";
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
  /**
   * Web pages the facts in the instructions came from. Each card names the
   * one it relies on, so the deck can link back to it.
   */
  webSources?: WebSource[];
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

/** The deck's style guide, as a block the writer reads before the request. */
function styleGuideBlock(styleGuide?: string | null): string | null {
  const text = styleGuide?.trim();
  return text
    ? `Deck style guide (the learner's lasting instructions for this deck; follow them unless the request says otherwise):\n"""\n${text}\n"""`
    : null;
}

export function buildWriteCardsUser(input: Omit<WriteCardsInput, keyof WriterBase | "style"> & { styleGuide?: string | null }): string {
  const parts = [
    `Deck: ${input.deckName}`,
    `Request: ${input.instructions.trim()}`,
    `Number of cards: ${input.count}`,
  ];
  const guide = styleGuideBlock(input.styleGuide);
  if (guide) parts.push(guide);
  if (input.webSources?.length) {
    parts.push(
      `The facts in the request come from these web pages. Use only facts the request states, and set each card's source_url to the page its facts come from (one of these URLs exactly), or null if none fits:\n${input.webSources
        .map((source) => `- ${source.title}: ${source.url}`)
        .join("\n")}`,
    );
  }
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
    schema: input.webSources?.length ? WRITTEN_WEB_CARDS_SCHEMA : WRITTEN_CARDS_SCHEMA,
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
    return [sourceUrl ? { ...written, source_url: sourceUrl } : written];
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
  "formatting",
] as const;

export type CardIssueKind = (typeof CARD_ISSUE_KINDS)[number];

export interface CardToAudit extends CardToRewrite {}

export interface CardAudit {
  ref: string;
  issues: Array<{ kind: CardIssueKind; note: string }>;
  /** One sentence on how to fix it; null when the card is fine. */
  fix: string | null;
}

export interface AuditCardsInput extends WriterBase {
  cards: CardToAudit[];
  /** What to look for this time, in the person's words (e.g. "check the facts"). */
  focus?: string;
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
- formatting: broken cloze syntax, stray markup, or a cloze that hides nothing useful.

Rules:
- Return every card you were given, with its ref unchanged. A card with no real problems gets an empty issues list and fix null; most decent cards should pass.
- Each note is one short sentence specific to the card. fix is one sentence saying how to repair it (e.g. "Split into two cards: one for the mechanism, one for the side effect.").
- Flag inaccurate only when you are confident; say what the correct fact is in the note.
- Follow the reviewer's focus when one is given, and report only issues of that kind if it names one.`;

/** Check cards against the quality rules (and their source passages) with the quality level's model. */
export async function auditCards(input: AuditCardsInput): Promise<CardWriterResult<CardAudit>> {
  const model = resolveGenerationModel(input.level, input.keys, input.env);
  const given = input.cards.slice(0, CARD_AUDIT_MAX_CARDS);
  const refs = new Set(given.map((card) => card.ref));
  const response = await requestJson(model, input.keys, {
    system: `${AUDIT_CARDS_SYSTEM}\n\n${CARD_QUALITY_RULES}`,
    user: [
      input.focus?.trim() ? `Reviewer's focus: ${input.focus.trim()}` : null,
      styleGuideBlock(input.styleGuide),
      `Cards:\n${JSON.stringify(given, null, 1)}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    schemaName: "card_audit",
    schema: CARD_AUDIT_SCHEMA,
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
    return [{ ref, issues, fix: issues.length ? text(card.fix) : null }];
  });
  return { cards, model, tokenUsage: response.tokenUsage };
}
