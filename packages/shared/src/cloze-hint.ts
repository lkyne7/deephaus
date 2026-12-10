/**
 * Index of the `}}` that closes a deletion whose answer starts at `from`, or -1.
 * Single braces inside the answer are matched first, so `{{c1::\frac{dy}{dx}}}`
 * ends at its own `}}` and not at the formula's (as @deephaus/rich-text reads it).
 */
function clozeCloseIndex(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\") i += 1;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      if (depth > 0) depth -= 1;
      else if (text[i + 1] === "}") return i;
    }
  }
  return text.indexOf("}}", from);
}

/** Where the `::` before a hint sits, outside any braces; -1 without one. */
function hintSeparatorIndex(inner: string): number {
  let depth = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "\\") i += 1;
    else if (ch === "{") depth += 1;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === ":" && inner[i + 1] === ":" && depth === 0 && i > 0) return i;
  }
  return -1;
}

/** Rewrite each `{{cN::answer::hint}}` deletion in `text`; text outside them is kept. */
export function mapClozes(
  text: string,
  rewrite: (deletion: { id: string; answer: string; hint: string | null; raw: string }) => string,
): string {
  const open = /\{\{(c\d+)::/g;
  let out = "";
  let from = 0;
  for (let match = open.exec(text); match; match = open.exec(text)) {
    const answerStart = match.index + match[0].length;
    const close = clozeCloseIndex(text, answerStart);
    if (close <= answerStart) continue;
    const inner = text.slice(answerStart, close);
    const separator = hintSeparatorIndex(inner);
    out += text.slice(from, match.index);
    out += rewrite({
      id: match[1]!,
      answer: separator < 0 ? inner : inner.slice(0, separator),
      hint: separator < 0 ? null : inner.slice(separator + 2),
      raw: text.slice(match.index, close + 2),
    });
    from = close + 2;
    open.lastIndex = from;
  }
  return out + text.slice(from);
}

/** Replace cloze spans with their inner text (images/markdown outside clozes are kept). */
export function stripClozeMarkup(text: string | null | undefined): string {
  if (!text?.trim()) return "";
  return mapClozes(text, ({ answer }) => answer).trim();
}

/** Remove the optional ::hint from cloze deletions, keeping `{{cN::answer}}`. */
export function stripClozeHints(text: string | null | undefined): string {
  if (!text) return "";
  return mapClozes(text, ({ id, answer, hint, raw }) => (hint === null ? raw : `{{${id}::${answer}}}`));
}

/** Add a default hint to any cloze deletion missing the `::hint` segment. */
export function ensureClozeHints(text: string | null | undefined): string {
  if (!text) return "";
  return mapClozes(text, ({ id, answer, hint, raw }) => (hint === null ? `{{${id}::${answer}::...}}` : raw));
}

/** Placeholder shown in review when a cloze deletion is hidden (Anki-style brackets). */
export function clozeHintPlaceholder(hint: string | null | undefined): string {
  const trimmed = hint?.trim();
  if (!trimmed) return "[...]";
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) return trimmed;
  return `[${trimmed}]`;
}
