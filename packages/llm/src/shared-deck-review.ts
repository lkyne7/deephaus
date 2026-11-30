import { z } from "zod";
import { requestHelperJson } from "./helper-model.js";
import type { LlmConfig } from "./generate.js";
import { MARKDOWN_LATEX_RULES } from "./prompts.js";
import type { RegenerateCardInput, RegeneratedCardFields } from "./regenerate-card.js";

/**
 * Shared decks: help for the people who keep them up.
 * ---------------------------------------------------------------------
 * `checkSuggestedChanges` reads a learner's suggested changes and says, per
 * card, whether they look right: accuracy, duplicates of other cards in the
 * deck, and card-writing quality. It advises; a maintainer still decides.
 *
 * `draftFlagFix` reads a card learners flagged, with their reasons and notes,
 * and drafts a corrected version of the same type for a maintainer to check.
 */

type CardText = {
  type: string;
  front: string | null;
  back: string | null;
  cloze_text: string | null;
  extra: string | null;
};

export interface SuggestedChangeInput {
  op: "edit" | "add" | "remove";
  /** The card as the deck has it; null for a new card. */
  current: CardText | null;
  /** What the learner wants it to say; null for a removal. */
  proposed: CardText | null;
  reason?: string | null;
  source?: string | null;
}

export interface CheckSuggestionInput {
  deckName?: string | null;
  changes: SuggestedChangeInput[];
  /** Questions of other cards in the deck that look related, for spotting duplicates. */
  relatedCards?: string[];
}

export type SuggestionVerdict = "looks_right" | "check" | "likely_wrong";

export interface SuggestionCheck {
  verdict: SuggestionVerdict;
  /** One or two sentences a maintainer reads first. */
  summary: string;
  /** Short notes per card, in the order the changes came. */
  items: Array<{ verdict: SuggestionVerdict; notes: string[] }>;
}

const VERDICTS = ["looks_right", "check", "likely_wrong"] as const;

const CHECK_SCHEMA = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: VERDICTS },
    summary: { type: "string" },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          verdict: { type: "string", enum: VERDICTS },
          notes: { type: "array", items: { type: "string" } },
        },
        required: ["verdict", "notes"],
        additionalProperties: false,
      },
    },
  },
  required: ["verdict", "summary", "items"],
  additionalProperties: false,
};

const checkSchema = z.object({
  verdict: z.enum(VERDICTS),
  summary: z.string(),
  items: z.array(z.object({ verdict: z.enum(VERDICTS), notes: z.array(z.string()) })),
});

const MAX_CHANGES = 20;
const MAX_RELATED = 40;

function text(card: CardText | null) {
  if (!card) return null;
  return { type: card.type, front: card.front, back: card.back, cloze_text: card.cloze_text, extra: card.extra };
}

function checkPrompt(input: CheckSuggestionInput): string {
  const lines: string[] = [];
  if (input.deckName?.trim()) lines.push(`Deck: ${input.deckName.trim()}`);
  lines.push("Suggested changes:");
  input.changes.slice(0, MAX_CHANGES).forEach((change, index) => {
    lines.push(
      JSON.stringify({
        n: index + 1,
        op: change.op,
        current: text(change.current),
        proposed: text(change.proposed),
        reason: change.reason ?? null,
        source: change.source ?? null,
      }),
    );
  });
  const related = (input.relatedCards ?? []).filter(Boolean).slice(0, MAX_RELATED);
  if (related.length > 0) {
    lines.push("", "Other cards already in the deck that may cover the same facts:");
    for (const question of related) lines.push(`- ${question.slice(0, 300)}`);
  }
  return lines.join("\n");
}

/** Check a learner's suggested changes to a shared deck, card by card. */
export async function checkSuggestedChanges(input: CheckSuggestionInput, config: LlmConfig): Promise<SuggestionCheck> {
  const { content } = await requestHelperJson(config, {
    system: [
      "You review suggested edits to a shared flashcard deck for its maintainers, who decide whether to accept them.",
      "For each change, judge:",
      "- Accuracy: is the proposed card factually correct, and is it more correct than the current card? Flag anything you are unsure of rather than guessing.",
      "- Duplicates: does a new or edited card repeat a fact another card in the deck already tests?",
      "- Card quality: one clear answer, no giveaways, cloze deletions well chosen, nothing lost that the current card had.",
      "- For a removal: is the card really a duplicate, wrong or outdated?",
      "Verdicts: looks_right (safe to accept), check (a maintainer should look closer), likely_wrong (probably should not be accepted).",
      "Notes are short, specific and plain: at most three per card, each under 25 words. Give no notes for a change that is simply fine.",
      "The summary is one or two sentences for the maintainer to read first.",
      "Return exactly one item per change, in order.",
      "Respond with JSON only.",
    ].join("\n"),
    user: checkPrompt(input),
    schemaName: "suggestion_check",
    schema: CHECK_SCHEMA,
    temperature: 0.2,
  });
  if (!content) throw new Error("The model returned an empty check.");
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch {
    throw new Error("The model returned invalid JSON.");
  }
  const parsed = checkSchema.safeParse(json);
  if (!parsed.success) throw new Error("The model's check did not match the expected shape.");
  const count = Math.min(input.changes.length, MAX_CHANGES);
  const items = parsed.data.items.slice(0, count).map((item) => ({
    verdict: item.verdict,
    notes: item.notes.map((note) => note.trim()).filter(Boolean).slice(0, 3),
  }));
  while (items.length < count) items.push({ verdict: "check", notes: [] });
  return { verdict: parsed.data.verdict, summary: parsed.data.summary.trim(), items };
}

/** Offline stand-in: every change "needs a look", so the flow can be exercised. */
export function createMockSuggestionCheck(input: CheckSuggestionInput): SuggestionCheck {
  const count = Math.min(input.changes.length, MAX_CHANGES);
  return {
    verdict: "check",
    summary: "This is a test check: no model is configured on this server.",
    items: Array.from({ length: count }, () => ({ verdict: "check" as const, notes: ["Test check, not a real review."] })),
  };
}

export interface DraftFlagFixInput {
  deckName?: string | null;
  card: RegenerateCardInput["card"];
  flags: Array<{ reason: string; note?: string | null }>;
}

export interface DraftFlagFixResult {
  card: RegeneratedCardFields;
  /** What the draft changes and why, in a sentence or two. */
  explanation: string;
}

const FIX_SCHEMA = {
  type: "object",
  properties: {
    front: { type: ["string", "null"] },
    back: { type: ["string", "null"] },
    cloze_text: { type: ["string", "null"] },
    extra: { type: ["string", "null"] },
    explanation: { type: "string" },
  },
  required: ["front", "back", "cloze_text", "extra", "explanation"],
  additionalProperties: false,
};

const fixSchema = z.object({
  front: z.string().nullable(),
  back: z.string().nullable(),
  cloze_text: z.string().nullable(),
  extra: z.string().nullable(),
  explanation: z.string(),
});

/** Draft a corrected version of a card learners flagged. */
export async function draftFlagFix(input: DraftFlagFixInput, config: LlmConfig): Promise<DraftFlagFixResult> {
  const typeRule =
    input.card.type === "cloze"
      ? "This is a cloze card: return `cloze_text` (Anki {{c1::...}} syntax) and optional `extra`; `front` and `back` are null."
      : "This is a basic card: return `front` and `back`, and optional `extra`; `cloze_text` is null.";
  const lines: string[] = [];
  if (input.deckName?.trim()) lines.push(`Deck: ${input.deckName.trim()}`);
  lines.push("Card:", JSON.stringify(text({ ...input.card })));
  lines.push("", "What learners reported:");
  for (const flag of input.flags.slice(0, 20)) {
    lines.push(`- ${flag.reason}${flag.note?.trim() ? `: ${flag.note.trim().slice(0, 500)}` : ""}`);
  }
  const { content } = await requestHelperJson(config, {
    system: [
      "You fix a flashcard in a shared deck that learners flagged as wrong, unclear, duplicate or outdated.",
      "Fix what the reports point to and nothing else: keep the card's type, its scope and its wording where it is fine.",
      "Only state facts you are confident are correct. If the reports are mistaken and the card is right, return it unchanged and say so.",
      typeRule,
      "`explanation` says in one or two plain sentences what you changed and why, for the maintainer.",
      MARKDOWN_LATEX_RULES,
      "Respond with JSON only.",
    ].join("\n"),
    user: lines.join("\n"),
    schemaName: "flag_fix",
    schema: FIX_SCHEMA,
    temperature: 0.2,
  });
  if (!content) throw new Error("The model returned an empty draft.");
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch {
    throw new Error("The model returned invalid JSON.");
  }
  const parsed = fixSchema.safeParse(json);
  if (!parsed.success) throw new Error("The model's draft did not match the expected card shape.");
  const { explanation, ...card } = parsed.data;
  return { card, explanation: explanation.trim() };
}

/** Offline stand-in for drafting a fix. */
export function createMockFlagFix(input: DraftFlagFixInput): DraftFlagFixResult {
  const { card } = input;
  const note = input.flags.find((flag) => flag.note?.trim())?.note?.trim();
  if (card.type === "cloze") {
    return {
      card: { front: null, back: null, cloze_text: card.cloze_text, extra: note ?? card.extra },
      explanation: "Test draft: no model is configured on this server.",
    };
  }
  return {
    card: { front: card.front, back: note ?? card.back, cloze_text: null, extra: card.extra },
    explanation: "Test draft: no model is configured on this server.",
  };
}
