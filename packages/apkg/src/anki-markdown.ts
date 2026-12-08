/**
 * Convert card text to the HTML an Anki field holds. Card text is Markdown;
 * Anki shows a field as HTML, so `**bold**`, lists and paragraph breaks would
 * otherwise appear as typed symbols on one line.
 *
 * Cloze deletions keep their `{{cN::answer::hint}}` markers (the answer itself
 * is converted) and formulas become MathJax: `$…$` to `\(…\)`, `$$…$$` to
 * `\[…\]`. Media is already `<img>` / `[sound:…]` by the time this runs.
 * Links become `<a href>`; one to anything but a web page or an email address
 * keeps only its text.
 */
import { safeLinkHref } from "@deephaus/shared";
import { Marked } from "marked";

// Line breaks count, as they do where the app shows a card. A link keeps its
// address only when it goes to a web page or an email address.
const markdown = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    link({ href, tokens }) {
      const text = this.parser.parseInline(tokens);
      const safe = safeLinkHref(href);
      return safe ? `<a href="${escapeHtml(safe).replace(/"/g, "&quot;")}">${text}</a>` : text;
    },
  },
});

/** A protected stretch: what it becomes, and the text it was (used where code is literal). */
type Protected = { html: string; raw: string };

const PLACEHOLDER = /DHANKIFIELD(\d+)END/g;
const CLOZE_OPEN = /\{\{c(\d+)::/g;

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Index of the `}}` that closes a deletion whose answer starts at `from`, or
 * -1. Braces inside the answer are matched first, as the card editor reads
 * them (packages/rich-text/src/serialize/cloze-syntax.ts).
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

type ClozeSpan = { start: number; end: number; number: string; answer: string; hint: string | null };

function clozeSpanAt(text: string, at: number): ClozeSpan | null {
  CLOZE_OPEN.lastIndex = at;
  const open = CLOZE_OPEN.exec(text);
  if (!open || open.index !== at) return null;
  const answerStart = at + open[0].length;
  const close = clozeCloseIndex(text, answerStart);
  if (close <= answerStart) return null;
  const inner = text.slice(answerStart, close);
  const separator = hintSeparatorIndex(inner);
  return {
    start: at,
    end: close + 2,
    number: open[1],
    answer: separator < 0 ? inner : inner.slice(0, separator),
    hint: separator < 0 ? null : inner.slice(separator + 2),
  };
}

/**
 * Anki ends a deletion at the first `}}` it meets, so braces that close
 * together inside one (`\frac{1}{x^{2}}`) are spaced apart, and an answer that
 * ends in a brace gets a space before the deletion's own `}}`.
 */
function spaceClosingBraces(text: string): string {
  return text.replace(/\}(?=\})/g, "} ");
}

function clozeMarkup(number: string, answer: string, hint: string | null): string {
  const spaced = answer.endsWith("}") ? `${answer} ` : answer;
  return `{{c${number}::${spaced}${hint ? `::${hint}` : ""}}}`;
}

/** A formula's source, with any deletions written inside it kept readable by Anki. */
function formulaSource(formula: string): string {
  let out = "";
  let from = 0;
  CLOZE_OPEN.lastIndex = 0;
  for (let open = CLOZE_OPEN.exec(formula); open; open = CLOZE_OPEN.exec(formula)) {
    const span = clozeSpanAt(formula, open.index);
    if (!span) continue;
    out += formula.slice(from, span.start) + clozeMarkup(span.number, spaceClosingBraces(span.answer), span.hint);
    from = span.end;
    CLOZE_OPEN.lastIndex = from;
  }
  return escapeHtml(out + formula.slice(from));
}

/** A `$` after an odd run of backslashes is written as `\$`: a dollar sign. */
function isEscaped(text: string, at: number): boolean {
  let slashes = 0;
  for (let i = at - 1; i >= 0 && text[i] === "\\"; i -= 1) slashes += 1;
  return slashes % 2 === 1;
}

/** `$12,000 a year and $5,000` is two prices: a `$` before a digit needs a closing `$` that hugs the formula. */
function isPriceSpan(text: string, open: number, close: number): boolean {
  return /\d/.test(text[open + 1] ?? "") && (/\s/.test(text[close - 1] ?? "") || /\d/.test(text[close + 1] ?? ""));
}

/** A `$$…$$` or `$…$` formula starting at `at`, as the card editor reads them. */
function latexAt(text: string, at: number): { block: boolean; raw: string; formula: string } | null {
  if (isEscaped(text, at)) return null;
  if (text[at + 1] === "$") {
    const end = text.indexOf("$$", at + 3);
    if (end < 0) return null;
    return { block: true, raw: text.slice(at, end + 2), formula: text.slice(at + 2, end).trim() };
  }
  if (text[at - 1] === "$") return null;
  const close = /[$\n]/.exec(text.slice(at + 1));
  if (!close || close[0] !== "$" || close.index === 0) return null;
  const end = at + 1 + close.index + 1;
  if (text[end] === "$") return null;
  if (isPriceSpan(text, at, end - 1)) return null;
  return { block: false, raw: text.slice(at, end), formula: text.slice(at + 1, end - 1) };
}

/** True when every deletion opened in `text` is also closed in it. */
function clozesAreClosed(text: string): boolean {
  CLOZE_OPEN.lastIndex = 0;
  for (let open = CLOZE_OPEN.exec(text); open; open = CLOZE_OPEN.exec(text)) {
    if (clozeCloseIndex(text, open.index + open[0].length) < 0) return false;
  }
  return true;
}

/** Swap deletions and formulas for placeholders so Markdown leaves them alone. */
function protect(text: string, tokens: Protected[], clozes: boolean, insideCloze: boolean): string {
  const next = clozes ? /\{\{c\d+::|\$/g : /\$/g;
  let out = "";
  let from = 0;
  const keep = (html: string, end: number) => {
    tokens.push({ html, raw: text.slice(from, end) });
    out += `DHANKIFIELD${tokens.length - 1}END`;
    from = end;
    next.lastIndex = end;
  };
  for (let match = next.exec(text); match; match = next.exec(text)) {
    out += text.slice(from, match.index);
    from = match.index;
    if (match[0] === "$") {
      const latex = latexAt(text, match.index);
      if (!latex || !clozesAreClosed(latex.raw)) continue;
      const source = formulaSource(latex.formula);
      const body = insideCloze ? spaceClosingBraces(source) : source;
      keep(latex.block ? `\\[${body}\\]` : `\\(${body}\\)`, match.index + latex.raw.length);
      continue;
    }
    const span = clozeSpanAt(text, match.index);
    if (!span) continue;
    const answer = inlineHtml(protect(span.answer, tokens, false, true), tokens);
    keep(clozeMarkup(span.number, answer, span.hint ? escapeHtml(span.hint) : null), span.end);
  }
  return out + text.slice(from);
}

function restore(html: string, tokens: Protected[]): string {
  return html.replace(PLACEHOLDER, (match, index: string, offset: number) => {
    const token = tokens[Number(index)];
    if (!token) return match;
    // Code and attribute values are literal: there the text stays as written.
    const before = html.slice(0, offset);
    const inTag = before.lastIndexOf("<") > before.lastIndexOf(">");
    const inCode =
      before.lastIndexOf("<code") > before.lastIndexOf("</code>") ||
      before.lastIndexOf("<pre") > before.lastIndexOf("</pre>");
    if (inTag) return escapeHtml(token.raw).replace(/"/g, "&quot;");
    return inCode ? escapeHtml(token.raw) : token.html;
  });
}

function inlineHtml(text: string, tokens: Protected[]): string {
  return restore((markdown.parseInline(text, { async: false }) as string).trim(), tokens);
}

/** Card text (Markdown) as the HTML of an Anki note field. */
export function markdownToAnkiHtml(text: string | null | undefined): string {
  const source = text?.trim();
  if (!source) return "";
  const tokens: Protected[] = [];
  const html = restore((markdown.parse(protect(source, tokens, true, false), { async: false }) as string).trim(), tokens);
  // One paragraph is the whole field; Anki needs no wrapper around it.
  const single = /^<p>([\s\S]*)<\/p>$/.exec(html);
  return single && !single[1].includes("<p>") ? single[1] : html;
}
