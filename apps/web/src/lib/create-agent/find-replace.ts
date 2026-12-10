/**
 * Find and replace across card text, for the card assistant's bulk edits.
 * Pure: the workspace decides which cards and saves the result.
 */

export type ReplaceField = "front" | "back" | "cloze_text" | "extra";

export const REPLACE_FIELDS: readonly ReplaceField[] = ["front", "back", "cloze_text", "extra"];

export type ReplaceOptions = {
  find: string;
  replace: string;
  /** Match upper and lower case exactly. Default false. */
  matchCase?: boolean;
  /** Only match whole words ("mg" not inside "omg"). Default false. */
  wholeWord?: boolean;
};

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The pattern for one find-and-replace; null when there's nothing to find. */
export function replacePattern(options: Pick<ReplaceOptions, "find" | "matchCase" | "wholeWord">): RegExp | null {
  const find = options.find;
  if (!find.trim()) return null;
  const body = escapeRegExp(find);
  // \b only works beside word characters; a find that starts or ends with a symbol is matched as given.
  const left = options.wholeWord && /^[\p{L}\p{N}]/u.test(find) ? "(?<![\\p{L}\\p{N}])" : "";
  const right = options.wholeWord && /[\p{L}\p{N}]$/u.test(find) ? "(?![\\p{L}\\p{N}])" : "";
  return new RegExp(`${left}${body}${right}`, options.matchCase ? "gu" : "giu");
}

/**
 * Carry the case of what was found onto the replacement when case is ignored:
 * "Colour" → "Color", "COLOUR" → "COLOR", "colour" → "color".
 */
export function matchCasing(found: string, replacement: string): string {
  if (!replacement || !/\p{L}/u.test(found)) return replacement;
  if (found === found.toUpperCase() && found !== found.toLowerCase() && found.length > 1) return replacement.toUpperCase();
  const first = found.charAt(0);
  if (first === first.toUpperCase() && first !== first.toLowerCase()) {
    return replacement.charAt(0).toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

/** `text` with every match replaced, and how many there were. */
export function replaceInText(text: string, options: ReplaceOptions): { text: string; count: number } {
  const pattern = replacePattern(options);
  if (!pattern || !text) return { text, count: 0 };
  let count = 0;
  const next = text.replace(pattern, (found) => {
    count++;
    // Text in the case that was asked for is replaced as asked: DNA → deoxyribonucleic acid, not in capitals.
    return options.matchCase || found === options.find ? options.replace : matchCasing(found, options.replace);
  });
  return { text: next, count };
}

export type ReplaceableCard = Record<ReplaceField, string | null>;

/**
 * The fields of one card that change, and how many replacements that makes.
 * Fields the card doesn't have, or that don't contain the text, are left out.
 */
export function replaceInCard(
  card: ReplaceableCard,
  options: ReplaceOptions,
  fields: readonly ReplaceField[] = REPLACE_FIELDS,
): { update: Partial<Record<ReplaceField, string>>; count: number } {
  const update: Partial<Record<ReplaceField, string>> = {};
  let count = 0;
  for (const field of fields) {
    const current = card[field];
    if (!current) continue;
    const result = replaceInText(current, options);
    if (result.count === 0 || result.text === current) continue;
    update[field] = result.text;
    count += result.count;
  }
  return { update, count };
}
