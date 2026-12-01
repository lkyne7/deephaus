import type { BrowseCardRow, ReviewCardPayload } from "@deephaus/api-client";

export function stripHtml(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function presentQueueCard(
  card: ReviewCardPayload,
  includeAnswers: boolean,
): Record<string, unknown> {
  const base = {
    id: card.id,
    queue_key: card.queue_key,
    cloze_ord: card.cloze_ord,
    type: card.type,
    tags: card.tags,
    state: card.state,
    due: card.due,
    reps: card.reps,
    lapses: card.lapses,
    is_new: card.is_new,
    intervals: card.intervals,
  };

  if (card.type === "basic") {
    return {
      ...base,
      front: stripHtml(card.front),
      ...(includeAnswers ? { back: stripHtml(card.back), extra: stripHtml(card.extra) } : {}),
    };
  }

  if (card.type === "cloze") {
    const text = includeAnswers ? card.cloze_text : maskClozeAnswers(card.cloze_text);
    return {
      ...base,
      cloze_text: stripHtml(text),
      ...(includeAnswers ? { extra: stripHtml(card.extra) } : {}),
    };
  }

  return {
    ...base,
    front: stripHtml(card.front),
    ...(includeAnswers ? { back: stripHtml(card.back), occlusion_data: card.occlusion_data } : {}),
  };
}

export function presentBrowseCard(card: BrowseCardRow): Record<string, unknown> {
  return {
    id: card.id,
    deck_id: card.deck_id,
    deck_name: card.deck_name,
    type: card.type,
    front: stripHtml(card.front),
    back: stripHtml(card.back),
    cloze_text: stripHtml(card.cloze_text),
    extra: stripHtml(card.extra),
    tags: card.tags,
    suspended: card.suspended,
  };
}

/**
 * A cloze deletion, as packages/shared/src/cloze-hint.ts reads one: everything
 * up to the closing `}}`, split into answer and hint at the first `::`. An
 * answer may hold a colon or a brace ("2:1", "10:30", LaTeX, inline styles).
 */
const CLOZE_DELETION = /\{\{c(\d+)::((?:(?!\}\})[\s\S])*?)\}\}/g;

/** Whether the text has at least one `{{cN::answer}}` deletion. */
export function hasClozeDeletion(clozeText: string): boolean {
  return /\{\{c\d+::[\s\S]+?\}\}/.test(clozeText);
}

/** Hide every answer; a deletion's hint stays, since it is part of the question. */
function maskClozeAnswers(clozeText: string | null): string | null {
  if (!clozeText) return clozeText;
  return clozeText.replace(CLOZE_DELETION, (_match, ord: string, content: string) => {
    const sep = content.indexOf("::");
    return sep === -1 ? `{{c${ord}::...}}` : `{{c${ord}::...::${content.slice(sep + 2)}}}`;
  });
}
