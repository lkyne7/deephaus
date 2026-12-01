/** One `{{cN::answer::hint}}` deletion found in card text. */
export type ClozeSpan = {
  /** Index of the opening `{{`. */
  start: number;
  /** Index just past the closing `}}`. */
  end: number;
  /** The N of cN. */
  number: number;
  answer: string;
  hint: string | null;
};

const CLOZE_OPEN = /\{\{c(\d+)::/g;

/**
 * Index of the `}}` that closes a deletion whose answer starts at `from`, or -1.
 * Single braces inside the answer are matched first, so `{{c1::\frac{1}{x^{2}}}}`
 * ends at its own `}}` and not at the formula's. An answer whose braces never
 * balance ends at the first `}}`, as it always did.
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

/** Where the `::` before a hint sits, outside any braces; -1 without a hint. */
function hintSeparatorIndex(inner: string): number {
  let depth = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "\\") i += 1;
    else if (ch === "{") depth += 1;
    else if (ch === "}") depth = Math.max(0, depth - 1);
    else if (ch === ":" && inner[i + 1] === ":" && depth === 0 && i > 0) {
      return i + 2 < inner.length ? i : -1;
    }
  }
  return -1;
}

/** The first deletion that opens at or after `from`, or null. */
export function nextClozeSpan(text: string, from = 0): ClozeSpan | null {
  CLOZE_OPEN.lastIndex = from;
  for (let open = CLOZE_OPEN.exec(text); open; open = CLOZE_OPEN.exec(text)) {
    const answerStart = open.index + open[0].length;
    const close = clozeCloseIndex(text, answerStart);
    // An empty or unclosed deletion is plain text.
    if (close > answerStart) {
      const inner = text.slice(answerStart, close);
      const separator = hintSeparatorIndex(inner);
      return {
        start: open.index,
        end: close + 2,
        number: Number(open[1]),
        answer: separator < 0 ? inner : inner.slice(0, separator),
        hint: separator < 0 ? null : inner.slice(separator + 2),
      };
    }
  }
  return null;
}

/** True when every deletion opened in `text` is also closed in it. */
export function clozeSyntaxIsClosed(text: string): boolean {
  CLOZE_OPEN.lastIndex = 0;
  for (let open = CLOZE_OPEN.exec(text); open; open = CLOZE_OPEN.exec(text)) {
    if (clozeCloseIndex(text, open.index + open[0].length) < 0) return false;
  }
  return true;
}

/** `text` with each deletion swapped for what `replace` returns, nested ones included. */
export function replaceClozeSpans(text: string, replace: (span: ClozeSpan) => string): string {
  let out = "";
  let from = 0;
  for (let span = nextClozeSpan(text, from); span; span = nextClozeSpan(text, from)) {
    out += text.slice(from, span.start) + replace({ ...span, answer: replaceClozeSpans(span.answer, replace) });
    from = span.end;
  }
  return out + text.slice(from);
}

/** `text` with deletion markup removed and the answers left in place. */
export function unwrapClozeSyntax(text: string): string {
  return text.includes("{{c") ? replaceClozeSpans(text, (span) => span.answer) : text;
}
