import type { BrowseCardRow, ReviewCardPayload } from "@deephaus/api-client";

export function stripHtml(value: string | null | undefined): string {
  if (!value) return "";
  return value
    // A tag starts with a letter: "p < 0.05 and r > 0.8" is text.
    .replace(/<\/?[a-z!][^>]*>/gi, " ")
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

/** Whether the text has at least one `{{cN::answer}}` deletion. */
export function hasClozeDeletion(clozeText: string): boolean {
  return /\{\{c\d+::[\s\S]+?\}\}/.test(clozeText);
}

/**
 * Where the deletion whose answer starts at `from` closes, and where its hint
 * begins, read as packages/shared/src/cloze-hint.ts does: braces inside the
 * answer are matched first, so a formula's own `}}` doesn't end it early.
 */
function readDeletion(text: string, from: number): { close: number; hint: number } {
  let depth = 0;
  let hint = -1;
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\") i += 1;
    else if (ch === "{") depth += 1;
    else if (ch === "}" && depth > 0) depth -= 1;
    else if (ch === "}" && text[i + 1] === "}") return { close: i, hint };
    else if (ch === ":" && text[i + 1] === ":" && depth === 0 && hint < 0 && i > from) hint = i + 2;
  }
  // Braces that never balance: end at the first `}}`, as study does.
  const close = text.indexOf("}}", from);
  return { close, hint: hint >= 0 && hint <= close ? hint : -1 };
}

/** Hide every answer; a deletion's hint stays, since it is part of the question. */
function maskClozeAnswers(clozeText: string | null): string | null {
  if (!clozeText) return clozeText;
  const open = /\{\{c(\d+)::/g;
  let out = "";
  let from = 0;
  for (let match = open.exec(clozeText); match; match = open.exec(clozeText)) {
    const { close, hint } = readDeletion(clozeText, match.index + match[0].length);
    if (close < 0) break;
    out += clozeText.slice(from, match.index);
    out += hint < 0 ? `{{c${match[1]}::...}}` : `{{c${match[1]}::...::${clozeText.slice(hint, close)}}}`;
    from = close + 2;
    open.lastIndex = from;
  }
  return out + clozeText.slice(from);
}
