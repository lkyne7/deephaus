import { parseInlineMarkup, type InlineMarks } from "./inline-markup";

// `$…$` and `$$…$$` mirror @deephaus/rich-text's markdown parser. RichCardContent lifts
// `$$…$$` onto its own line first; anywhere else (list rows) it renders inline.
// `\$` is a dollar sign. A `$` before a digit opens a formula only when its closing
// `$` hugs the formula and starts no price: `$12,000 a year and $5,000` is prices.
const MATH_AT = new RegExp(
  [
    String.raw`(?<![$\\])\$(?!\$)((?!\d)[^$\n]+?(?=\$(?!\$))|\d(?:[^$\n]*?[^\s$])?(?=\$(?![$\d])))\$`,
    String.raw`\$\$([\s\S]+?)\$\$`,
  ].join("|"),
  "y",
);
const NEXT_TOKEN = /\{\{c\d+::|\$/g;
const CLOZE_OPEN = /\{\{c(\d+)::/y;

export type FormulaPart = { kind: "text"; value: string } | { kind: "math"; formula: string };

/**
 * Prose split at its formulas and nothing else: no deletions, no inline markup.
 * Prices stay text and a backslash-dollar is a dollar sign. For text the tutor writes.
 */
export function splitFormulas(text: string): FormulaPart[] {
  const parts: FormulaPart[] = [];
  let buffer = "";
  let from = 0;
  const flush = (upTo: number) => {
    buffer += text.slice(from, upTo);
    from = upTo;
  };
  for (let at = text.indexOf("$"); at >= 0; at = text.indexOf("$", at)) {
    if (text[at - 1] === "\\") {
      flush(at - 1);
      from = at;
      at += 1;
      continue;
    }
    MATH_AT.lastIndex = at;
    const math = MATH_AT.exec(text);
    if (!math) {
      at += 1;
      continue;
    }
    flush(at);
    if (buffer) parts.push({ kind: "text", value: buffer });
    buffer = "";
    parts.push({ kind: "math", formula: math[1] ?? (math[2] ?? "").trim() });
    from = at = at + math[0].length;
  }
  flush(text.length);
  if (buffer) parts.push({ kind: "text", value: buffer });
  return parts;
}

/** Stands in for a deletion or formula while the inline markup around it is read. */
const PLACEHOLDER = /(\d+)/g;

export type ClozeToken =
  | { kind: "math"; formula: string }
  | { kind: "cloze"; ord: number; answer: string; hint?: string };

export type ClozeSegment =
  | { kind: "text"; value: string; marks: InlineMarks }
  | (ClozeToken & { marks: InlineMarks });

/** One `{{cN::answer::hint}}` deletion found in card text or inside a formula. */
export type ClozeSpan = { start: number; end: number; ord: number; answer: string; hint?: string };

/**
 * Index of the `}}` that closes a deletion whose answer starts at `from`, or -1.
 * Single braces inside the answer are matched first, so `{{c1::$\ce{NH3}$}}` and
 * `{{c1::\frac{1}{x^{2}}}}` end at their own `}}` and not at the formula's. Mirrors
 * @deephaus/rich-text's cloze-syntax.ts, which the web reads cards with.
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

/** The deletion that opens exactly at `at`, or null. An empty or unclosed one is plain text. */
function clozeSpanAt(text: string, at: number): ClozeSpan | null {
  CLOZE_OPEN.lastIndex = at;
  const open = CLOZE_OPEN.exec(text);
  if (!open) return null;
  const answerStart = at + open[0].length;
  const close = clozeCloseIndex(text, answerStart);
  if (close <= answerStart) return null;
  const inner = text.slice(answerStart, close);
  const separator = hintSeparatorIndex(inner);
  return {
    start: at,
    end: close + 2,
    ord: Number.parseInt(open[1]!, 10),
    answer: separator < 0 ? inner : inner.slice(0, separator),
    hint: separator < 0 ? undefined : inner.slice(separator + 2) || undefined,
  };
}

/** Every deletion written in `text`, outermost only, in reading order. */
export function clozeSpans(text: string): ClozeSpan[] {
  const spans: ClozeSpan[] = [];
  for (let at = text.indexOf("{{c"); at >= 0; at = text.indexOf("{{c", at)) {
    const span = clozeSpanAt(text, at);
    if (span) spans.push(span);
    at = span ? span.end : at + 3;
  }
  return spans;
}

/**
 * A formula with deletions written inside it (`\ce{N2 + 3H2 <=> 2{{c1::NH3}}}`) as it
 * should be drawn: each deletion swapped for what `replace` returns for it.
 */
export function replaceFormulaClozes(formula: string, replace: (span: ClozeSpan) => string): string {
  if (!formula.includes("{{c")) return formula;
  let out = "";
  let from = 0;
  for (const span of clozeSpans(formula)) {
    out += formula.slice(from, span.start) + replace({ ...span, answer: replaceFormulaClozes(span.answer, replace) });
    from = span.end;
  }
  return out + formula.slice(from);
}

/**
 * `text` made safe to sit inside a formula's `\text{…}`: the blank's `[...]` or hint.
 * For MathJax, which unlike the web's KaTeX draws `%`, `_`, `&`, `#`, `^` and `~` there
 * as they are and would show an escape's backslash (`5\%`).
 */
export function texText(text: string): string {
  return text.replace(/[\\{}$]/g, (ch) => `\\${ch}`);
}

export type ClozeMode = "hidden" | "revealed" | "plain" | "list";
export type ClozeLook = "blank" | "answer" | "text";

/** How one deletion draws: an empty blank, the answer in the cloze tint, or plain text. */
export function clozeLook(
  ord: number,
  mode: ClozeMode,
  activeClozeOrd: number | null | undefined,
  studyView: boolean,
): ClozeLook {
  if (mode === "list") return "blank";
  const asking = activeClozeOrd != null && activeClozeOrd > 0;
  // While one blank is asked, its siblings read as ordinary words.
  if (asking && ord !== activeClozeOrd && (studyView || mode === "hidden")) return "text";
  return mode === "hidden" ? "blank" : "answer";
}

/** Deletions numbered `ord` written inside a formula, each one step of a one-by-one card. */
export function countFormulaClozes(formula: string, ord: number): number {
  return clozeSpans(formula).filter((span) => span.ord === ord).length;
}

/**
 * A formula with deletions written inside it, ready to draw. A hidden deletion is a
 * `[...]` (or its hint) set in the formula; any other reads as its answer. Mirrors
 * `formulaInClozeMode` in @deephaus/rich-text's serialize/html.ts.
 */
export function formulaInClozeMode(
  formula: string,
  options: {
    mode: ClozeMode;
    activeClozeOrd?: number | null;
    studyView?: boolean;
    /** One-by-one: called once per asked deletion, true when it is shown already. */
    shownStep?: () => boolean;
  },
): string {
  if (!formula.includes("{{c")) return formula;
  let out = "";
  let from = 0;
  for (const span of clozeSpans(formula)) {
    let look = clozeLook(span.ord, options.mode, options.activeClozeOrd, options.studyView ?? false);
    if (look === "blank" && span.ord === options.activeClozeOrd && options.shownStep?.()) look = "answer";
    const hint = span.hint?.trim();
    out +=
      formula.slice(from, span.start) +
      (look === "blank"
        ? `\\text{${texText(hint ? `[${hint}]` : "[...]")}}`
        : // A deletion nested in an answer reads as its own answer.
          replaceFormulaClozes(span.answer, (inner) => inner.answer));
    from = span.end;
  }
  return out + formula.slice(from);
}

/**
 * Deletions and formulas are lifted out first, so `**{{c1::x}}**` is a bold blank and
 * markup inside a deletion (`{{c1::<u>**P**</u>urkinje}}`, common in Anki decks) is
 * read with the answer instead of shown as written. Whichever opens first keeps the
 * other whole inside it: a formula inside a deletion stays in its answer (`{{c1::$x^2$}}`),
 * and a deletion inside a formula stays in the formula's text. Mirrors
 * @deephaus/rich-text's `markdownToRichTextJson`, which the web renders from.
 */
export function parseSegments(text: string): ClozeSegment[] {
  const tokens: ClozeToken[] = [];
  let stripped = "";
  let from = 0;
  NEXT_TOKEN.lastIndex = 0;
  for (let match = NEXT_TOKEN.exec(text); match; match = NEXT_TOKEN.exec(text)) {
    let token: ClozeToken | null = null;
    let end = match.index;
    if (match[0] === "$") {
      MATH_AT.lastIndex = match.index;
      const math = MATH_AT.exec(text);
      // "$5 and {{c1::$10}}" is two prices, not a formula that swallows half a deletion.
      if (math && clozeSpans(math[0]).length === (math[0].match(/\{\{c\d+::/g) ?? []).length) {
        token = { kind: "math", formula: math[1] ?? (math[2] ?? "").trim() };
        end = match.index + math[0].length;
      }
    } else {
      const span = clozeSpanAt(text, match.index);
      if (span) {
        token = { kind: "cloze", ord: span.ord, answer: span.answer, hint: span.hint };
        end = span.end;
      }
    }
    if (!token) continue;
    tokens.push(token);
    stripped += `${text.slice(from, match.index)}${tokens.length - 1}`;
    from = end;
    NEXT_TOKEN.lastIndex = end;
  }
  stripped += text.slice(from);

  const segments: ClozeSegment[] = [];
  for (const run of parseInlineMarkup(stripped)) {
    let lastIndex = 0;
    for (const match of run.text.matchAll(PLACEHOLDER)) {
      const index = match.index ?? 0;
      if (index > lastIndex) {
        segments.push({ kind: "text", value: run.text.slice(lastIndex, index), marks: run.marks });
      }
      const token = tokens[Number(match[1])];
      if (token) segments.push({ ...token, marks: run.marks });
      lastIndex = index + match[0].length;
    }
    if (lastIndex < run.text.length) {
      segments.push({ kind: "text", value: run.text.slice(lastIndex), marks: run.marks });
    }
  }
  return segments;
}

export function hasMarks(marks: InlineMarks): boolean {
  return Boolean(
    marks.bold || marks.italic || marks.underline || marks.strike || marks.sup || marks.sub || marks.color || marks.link,
  );
}

export function mergeMarks(outer: InlineMarks, inner: InlineMarks): InlineMarks {
  return {
    bold: outer.bold || inner.bold,
    italic: outer.italic || inner.italic,
    underline: outer.underline || inner.underline,
    strike: outer.strike || inner.strike,
    sup: outer.sup || inner.sup,
    sub: outer.sub || inner.sub,
    color: inner.color ?? outer.color,
    link: inner.link ?? outer.link,
  };
}

/** Deletions numbered `ord` in `text`, each one step of a one-by-one card; those inside a formula count too. */
export function countAskedClozes(text: string, ord: number): number {
  let count = 0;
  for (const segment of parseSegments(text)) {
    if (segment.kind === "cloze") count += segment.ord === ord ? 1 : 0;
    else if (segment.kind === "math") count += countFormulaClozes(segment.formula, ord);
  }
  return count;
}
