/** A run of 7 or more comma-separated numbers, such as a list of page numbers. */
const NUMBER_LIST = /\b\d+(?:, \d+){6,}\b/g;
const NUMBERS_KEPT = 6;
const MAX_CHARS = 240;

/**
 * A failed job's error, short enough for a banner or a chat line. Long lists
 * of numbers (an extraction naming every unreadable page) keep the first few
 * and count the rest, and anything still too long is cut at a word.
 */
export function shortTaskError(message: string, maxChars = MAX_CHARS): string {
  let text = message.trim().replace(NUMBER_LIST, (list) => {
    const numbers = list.split(", ");
    return `${numbers.slice(0, NUMBERS_KEPT).join(", ")} and ${numbers.length - NUMBERS_KEPT} more`;
  });
  if (text.length > maxChars) {
    const cut = text.slice(0, maxChars);
    const space = cut.lastIndexOf(" ");
    text = `${(space > maxChars * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:]+$/, "")}…`;
  }
  return text;
}
