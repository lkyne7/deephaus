import "server-only";

import {
  checkSuggestedChanges,
  createMockFlagFix,
  createMockSuggestionCheck,
  draftFlagFix,
  sanitizeRegeneratedCard,
  type LlmConfig,
  type RegeneratedCardFields,
  type SuggestionCheck,
} from "@deephaus/llm";
import type { SupabaseClient } from "@supabase/supabase-js";
import { plainText } from "@deephaus/shared";
import {
  creditIdempotencyKey,
  releaseAiCredits,
  reserveAiCredits,
  settleAiCredits,
} from "@/lib/credits/service";
import { applyDeckEdits } from "./apply-edits";
import { cardFields, sameCard } from "./card-fields";
import { fetchAllRows } from "./db";
import { notify } from "./notifications";
import { needsSecondMaintainer, SECOND_MAINTAINER_MESSAGE } from "./sharing";
import { PUBLICATION_CARD_COLUMNS, type PublicationCardContent } from "./types";

/** What one AI check of a suggestion, or one drafted fix, costs the maintainer who asks. */
export const SHARED_AI_CREDITS = 1;

const mockModel = () => process.env.DEEPHAUS_USE_MOCK_LLM === "true" || !process.env.OPENAI_API_KEY;

function llmConfig(): LlmConfig {
  return {
    apiKey: process.env.OPENAI_API_KEY ?? "",
    anthropicApiKey: process.env.ANTHROPIC_API_KEY || undefined,
  };
}

/** Reserve a credit, do the work, settle; release on failure. Free in mock mode. */
async function charged<T>(
  input: { userId: string; action: string; resourceType: string; resourceId: string; idempotency: string | null },
  work: () => Promise<T>,
): Promise<T> {
  if (mockModel()) return work();
  const idempotencyKey = creditIdempotencyKey(input.userId, input.action, input.idempotency);
  await reserveAiCredits({
    userId: input.userId,
    idempotencyKey,
    action: input.action,
    reservedCredits: SHARED_AI_CREDITS,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
  });
  try {
    const result = await work();
    await settleAiCredits({ userId: input.userId, idempotencyKey, chargedCredits: SHARED_AI_CREDITS });
    return result;
  } catch (error) {
    await releaseAiCredits({ userId: input.userId, idempotencyKey }).catch((releaseError: unknown) =>
      console.error(`[${input.action}] failed to release credit reservation`, releaseError),
    );
    throw error;
  }
}

const STOP = new Set(["which", "what", "where", "there", "their", "about", "these", "those", "would", "could", "should", "after", "before"]);

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/\{\{c\d+::([^}:]*)(::[^}]*)?\}\}/g, "$1")
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length >= 5 && !STOP.has(word)),
  );
}

/** Other cards in the deck that share words with the suggested ones, for spotting duplicates. */
async function relatedQuestions(
  service: SupabaseClient,
  publicationId: string,
  cards: PublicationCardContent[],
  exclude: Set<string>,
): Promise<string[]> {
  const wanted = new Set<string>();
  for (const card of cards) for (const word of words(`${plainText(card.front)} ${plainText(card.cloze_text)} ${plainText(card.back)}`)) wanted.add(word);
  if (wanted.size === 0) return [];
  // The whole deck, a page at a time: one read stops at the response cap, and a
  // duplicate among the cards past it would go unseen.
  const data = await fetchAllRows<Record<string, unknown>>((from, to) =>
    service
      .from("publication_cards")
      .select(`id, source_card_id, ${PUBLICATION_CARD_COLUMNS}`)
      .eq("publication_id", publicationId)
      .order("id", { ascending: true })
      .range(from, to),
  ).catch(() => []);
  return data
    .filter((row) => !exclude.has(row.source_card_id as string))
    .map((row) => {
      const card = row as unknown as PublicationCardContent;
      const question = plainText(card.front) || plainText(card.cloze_text);
      const shared = [...words(`${question} ${plainText(card.back)}`)].filter((word) => wanted.has(word)).length;
      return { question, shared };
    })
    .filter((row) => row.question && row.shared >= 2)
    .sort((a, b) => b.shared - a.shared)
    .slice(0, 25)
    .map((row) => row.question);
}

/**
 * Check a suggestion with AI, at the asking maintainer's cost. The check is
 * kept on the suggestion; asking again before it changes reuses it for free.
 */
export async function checkSuggestionWithAi(
  service: SupabaseClient,
  input: { publicationId: string; suggestionId: string; userId: string; idempotency: string | null },
): Promise<{ check: SuggestionCheck; cached: boolean }> {
  const { data: suggestion } = await service
    .from("deck_suggestions")
    .select("id, publication_id, status, updated_at, ai_check, ai_checked_at")
    .eq("id", input.suggestionId)
    .maybeSingle();
  if (!suggestion || suggestion.publication_id !== input.publicationId) throw new Error("Suggestion not found");
  if (
    suggestion.ai_check &&
    suggestion.ai_checked_at &&
    Date.parse(suggestion.ai_checked_at as string) >= Date.parse(suggestion.updated_at as string)
  ) {
    return { check: suggestion.ai_check as SuggestionCheck, cached: true };
  }

  const [{ data: items }, { data: deck }] = await Promise.all([
    service
      .from("deck_suggestion_items")
      .select("op, source_card_id, reason, source_url, base, proposed, sort_order")
      .eq("suggestion_id", input.suggestionId)
      .order("sort_order", { ascending: true }),
    service.from("deck_publications").select("title").eq("id", input.publicationId).maybeSingle(),
  ]);
  const rows = (items ?? []) as Array<{
    op: "edit" | "add" | "remove";
    source_card_id: string | null;
    reason: string | null;
    source_url: string | null;
    base: PublicationCardContent | null;
    proposed: PublicationCardContent | null;
  }>;
  if (rows.length === 0) throw new Error("This suggestion has nothing to check");

  // What the deck says now, not what it said when the suggestion was made.
  const sourceIds = rows.map((row) => row.source_card_id).filter((id): id is string => !!id);
  const current = new Map<string, PublicationCardContent>();
  if (sourceIds.length > 0) {
    const { data: cards } = await service
      .from("publication_cards")
      .select(`source_card_id, ${PUBLICATION_CARD_COLUMNS}`)
      .eq("publication_id", input.publicationId)
      .in("source_card_id", sourceIds);
    for (const card of (cards ?? []) as Array<Record<string, unknown>>) {
      current.set(card.source_card_id as string, cardFields(card as unknown as PublicationCardContent));
    }
  }
  const related = await relatedQuestions(
    service,
    input.publicationId,
    rows.map((row) => row.proposed ?? row.base).filter((card): card is PublicationCardContent => !!card),
    new Set(sourceIds),
  );
  const request = {
    deckName: (deck?.title as string | undefined) ?? null,
    relatedCards: related,
    changes: rows.map((row) => ({
      op: row.op,
      current: row.source_card_id ? (current.get(row.source_card_id) ?? row.base) : null,
      proposed: row.proposed,
      reason: row.reason,
      source: row.source_url,
    })),
  };

  const check = await charged(
    {
      userId: input.userId,
      action: "shared:check-suggestion",
      resourceType: "deck_suggestion",
      resourceId: input.suggestionId,
      idempotency: input.idempotency,
    },
    async () => (mockModel() ? createMockSuggestionCheck(request) : checkSuggestedChanges(request, llmConfig())),
  );
  await service
    .from("deck_suggestions")
    .update({ ai_check: check, ai_checked_at: new Date().toISOString() })
    .eq("id", input.suggestionId);
  return { check, cached: false };
}

export type DraftedFix = {
  current: PublicationCardContent;
  /** The drafted card; null when the AI thinks the card is right as it is. */
  draft: PublicationCardContent | null;
  explanation: string;
};

/** Draft a fix for a flagged card with AI, at the asking maintainer's cost. Nothing is saved. */
export async function draftFixWithAi(
  service: SupabaseClient,
  input: { publicationId: string; sourceCardId: string; userId: string; idempotency: string | null },
): Promise<DraftedFix> {
  const [{ data: card }, { data: flags }, { data: deck }] = await Promise.all([
    service
      .from("publication_cards")
      .select(PUBLICATION_CARD_COLUMNS)
      .eq("publication_id", input.publicationId)
      .eq("source_card_id", input.sourceCardId)
      .maybeSingle(),
    service
      .from("deck_flags")
      .select("reason, note")
      .eq("publication_id", input.publicationId)
      .eq("source_card_id", input.sourceCardId)
      .eq("status", "open"),
    service.from("deck_publications").select("title").eq("id", input.publicationId).maybeSingle(),
  ]);
  if (!card) throw new Error("That card isn't in the deck any more");
  const current = cardFields(card as unknown as PublicationCardContent);
  if (current.type !== "basic" && current.type !== "cloze") {
    throw new Error("Drafting a fix works on front/back and cloze cards");
  }
  if (!flags || flags.length === 0) throw new Error("Nobody has flagged this card");

  const original = {
    type: current.type,
    front: current.front,
    back: current.back,
    cloze_text: current.cloze_text,
    extra: current.extra,
    tags: current.tags,
  };
  const request = {
    deckName: (deck?.title as string | undefined) ?? null,
    card: original,
    flags: flags.map((flag) => ({ reason: flag.reason as string, note: (flag.note as string | null) ?? null })),
  };
  const result = await charged(
    {
      userId: input.userId,
      action: "shared:draft-fix",
      resourceType: "deck_card",
      resourceId: input.sourceCardId,
      idempotency: input.idempotency,
    },
    async () => (mockModel() ? createMockFlagFix(request) : draftFlagFix(request, llmConfig())),
  );
  return { current, draft: draftedCard(current, original, result.card), explanation: result.explanation };
}

/**
 * The drafted card, or null when it changes nothing. The shared sanitizer
 * ignores Extra on front/back cards, so a fix that only adds an Extra (often
 * what flaggers ask for) is checked here instead of being dropped.
 */
function draftedCard(
  current: PublicationCardContent,
  original: Parameters<typeof sanitizeRegeneratedCard>[0],
  patch: RegeneratedCardFields,
): PublicationCardContent | null {
  const fields = sanitizeRegeneratedCard(original, patch);
  if (current.type !== "basic") return fields ? { ...current, ...fields } : null;
  const extra = typeof patch.extra === "string" ? patch.extra.trim() || null : current.extra;
  const draft = {
    ...current,
    front: fields?.front ?? current.front,
    back: fields?.back ?? current.back,
    extra,
  };
  return sameCard(draft, current) ? null : draft;
}

/**
 * Publish a maintainer's fix to a flagged card. The flags close, and the
 * people who flagged it are told it was fixed.
 */
export async function publishFlagFix(
  service: SupabaseClient,
  input: { publicationId: string; sourceCardId: string; userId: string; card: PublicationCardContent; summary?: string | null },
) {
  const { data: card } = await service
    .from("publication_cards")
    .select(PUBLICATION_CARD_COLUMNS)
    .eq("publication_id", input.publicationId)
    .eq("source_card_id", input.sourceCardId)
    .maybeSingle();
  if (!card) throw new Error("That card isn't in the deck any more");
  const current = cardFields(card as unknown as PublicationCardContent);
  const { data: flaggers } = await service
    .from("deck_flags")
    .select("user_id")
    .eq("publication_id", input.publicationId)
    .eq("source_card_id", input.sourceCardId)
    .eq("status", "open");
  // A fix answers a flag. Without one this would be a way to edit any card unreviewed.
  if (!flaggers || flaggers.length === 0) throw new Error("Nobody has flagged this card");
  // It publishes straight away, with no suggestion a second maintainer could review.
  if (await needsSecondMaintainer(service, input.publicationId, input.userId)) {
    throw new Error(
      `${SECOND_MAINTAINER_MESSAGE} Make the fix in your copy and publish it from the deck's page, so another maintainer can accept it.`,
    );
  }

  const result = await applyDeckEdits(service, {
    publicationId: input.publicationId,
    actorId: input.userId,
    summary: input.summary?.trim() || "Fixed a flagged card",
    edits: [
      {
        op: "edit",
        source_card_id: input.sourceCardId,
        base: current,
        proposed: { ...current, ...cardFields({ ...current, ...input.card }), sort_order: current.sort_order },
      },
    ],
  });
  if (result.changeId) {
    await notify(
      service,
      [...new Set((flaggers ?? []).map((row) => row.user_id as string).filter(Boolean))].map((userId) => ({
        user_id: userId,
        kind: "deck_updated" as const,
        publication_id: input.publicationId,
        change_id: result.changeId,
        actor_id: input.userId,
        data: { fixed_flag: true, question: plainText(current.front) || plainText(current.cloze_text) },
      })),
    );
  }
  return result;
}
