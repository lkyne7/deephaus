import { marked, type Token as MarkdownToken } from "marked";
import type { JSONContent } from "@tiptap/core";
import type { CardRichTextContent } from "../types.js";
import { clozeClassName } from "../extensions/cloze-colors.js";
import { clozeSyntaxIsClosed, nextClozeSpan } from "./cloze-syntax.js";
import { htmlToRichTextJson, richTextToHtml, richTextToPlainText } from "./html.js";
import { richTextToMarkdown } from "./markdown.js";

marked.setOptions({ gfm: true, breaks: true });

type Token = {
  type: "cloze" | "latexBlock" | "latexInline";
  /** The text as written. */
  value: string;
  /** For a cloze: its parts, the answer with any math in it protected in turn. */
  cloze?: { id: string; answer: string; hint: string | null };
};

const PLACEHOLDER = /DHPROTECTEDTOKEN(\d+)END/g;

/** A `$` after an odd run of backslashes is written as `\$`: a dollar sign. */
function isEscaped(text: string, at: number): boolean {
  let slashes = 0;
  for (let i = at - 1; i >= 0 && text[i] === "\\"; i -= 1) slashes += 1;
  return slashes % 2 === 1;
}

/**
 * Prices, not a formula: `$12,000 a year and $5,000` or `from $10 to $15`.
 * A `$` followed by a digit only opens a formula when its closing `$` hugs the
 * formula (no space before it) and is not itself the start of a price.
 */
function isPriceSpan(markdown: string, open: number, close: number): boolean {
  return /\d/.test(markdown[open + 1] ?? "") && (/\s/.test(markdown[close - 1] ?? "") || /\d/.test(markdown[close + 1] ?? ""));
}

/** A `$$…$$` or `$…$` formula starting at `at`, or null. */
function latexAt(markdown: string, at: number): { type: "latexBlock" | "latexInline"; raw: string } | null {
  let end: number;
  let type: "latexBlock" | "latexInline";
  if (isEscaped(markdown, at)) return null;
  if (markdown[at + 1] === "$") {
    end = markdown.indexOf("$$", at + 3);
    if (end < 0) return null;
    end += 2;
    type = "latexBlock";
  } else {
    if (markdown[at - 1] === "$") return null;
    const close = /[$\n]/.exec(markdown.slice(at + 1));
    if (!close || close[0] !== "$" || close.index === 0) return null;
    end = at + 1 + close.index + 1;
    if (markdown[end] === "$") return null;
    if (isPriceSpan(markdown, at, end - 1)) return null;
    type = "latexInline";
  }
  const raw = markdown.slice(at, end);
  // "$5 and {{c1::$10}}" is two prices, not a formula that swallows half a deletion.
  return clozeSyntaxIsClosed(raw) ? { type, raw } : null;
}

export type FormulaSegment = { type: "text" | "inline" | "block"; value: string };

/**
 * Plain text split at its `$…$` and `$$…$$` formulas, read the way card text
 * is (prices stay text, `\$` is a dollar sign). For text that is prose with
 * the odd formula in it and no other markup, such as the tutor's answers.
 */
export function splitFormulas(text: string): FormulaSegment[] {
  const segments: FormulaSegment[] = [];
  let from = 0;
  const pushText = (to: number) => {
    if (to > from) segments.push({ type: "text", value: text.slice(from, to).replace(/\\\$/g, "$") });
  };
  for (let at = text.indexOf("$"); at >= 0; at = text.indexOf("$", at)) {
    const latex = latexAt(text, at);
    if (!latex) {
      at += 1;
      continue;
    }
    pushText(at);
    const block = latex.type === "latexBlock";
    const value = block ? latex.raw.slice(2, -2).trim() : latex.raw.slice(1, -1);
    if (value) segments.push({ type: block ? "block" : "inline", value });
    at += latex.raw.length;
    from = at;
  }
  pushText(text.length);
  return segments;
}

/**
 * Swap deletions and formulas for placeholders so Markdown leaves them alone.
 * Whichever opens first wins and keeps the other whole inside it: a deletion
 * inside a formula stays part of the formula's text, and a formula inside a
 * deletion is protected within the deletion's answer.
 */
function tokenizeProtected(
  markdown: string,
  tokens: Token[] = [],
  clozes = true,
): { tokens: Token[]; stripped: string } {
  const next = clozes ? /\{\{c\d+::|\$/g : /\$/g;
  let stripped = "";
  let from = 0;
  const protect = (token: Token, end: number) => {
    tokens.push(token);
    stripped += `DHPROTECTEDTOKEN${tokens.length - 1}END`;
    from = end;
    next.lastIndex = end;
  };
  for (let match = next.exec(markdown); match; match = next.exec(markdown)) {
    stripped += markdown.slice(from, match.index);
    from = match.index;
    if (match[0] === "$") {
      const latex = latexAt(markdown, match.index);
      if (latex) protect({ type: latex.type, value: latex.raw }, match.index + latex.raw.length);
      continue;
    }
    const span = nextClozeSpan(markdown, match.index);
    if (!span || span.start !== match.index) continue;
    protect(
      {
        type: "cloze",
        value: markdown.slice(span.start, span.end),
        cloze: {
          id: `c${span.number}`,
          // A deletion nested in the answer stays as written: a card holds one per range.
          answer: tokenizeProtected(span.answer, tokens, false).stripped,
          hint: span.hint,
        },
      },
      span.end,
    );
  }
  return { tokens, stripped: stripped + markdown.slice(from) };
}

/** Every formula a line of card text is read as having, as written, in order. */
export function formulaSources(markdown: string): string[] {
  return tokenizeProtected(markdown)
    .tokens.filter((token) => token.type !== "cloze")
    .map((token) => token.value);
}

/** The inline Markdown `text` is read as. */
export function lexInlineMarkdown(text: string): MarkdownToken[] {
  return marked.Lexer.lexInline(text, marked.defaults);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/"/g, "&quot;");
}

/**
 * Inline markup allowed inside a cloze deletion. Anki decks (AnKing mnemonics
 * in particular) style the cue letter of each hidden item, e.g.
 * `{{c1::<u>**S**</u>epsis}}`, so the cloze body goes through the inline
 * Markdown parser instead of being escaped verbatim. Block syntax is not
 * meaningful inside a cloze; anything the card schema doesn't know is dropped
 * by `generateJSON` and the final output is allow-list sanitized anyway.
 */
function clozeBodyToHtml(body: string): string {
  // `\$5` is a dollar sign (the parser below unescapes it the same way).
  if (!/[*_~<`&[]/.test(body)) return escapeHtml(body.replace(/(?<!\\)((?:\\\\)*)\\\$/g, "$1$"));
  return marked.parseInline(body, { async: false }) as string;
}

/** Placeholders in `text` put back as the text they stand for. */
function rawText(text: string, tokens: Token[]): string {
  return text.replace(PLACEHOLDER, (match, index: string) => tokens[Number(index)]?.value ?? match);
}

function clozeToHtml(token: Token, tokens: Token[], literal: boolean): string {
  if (!token.cloze) return escapeHtml(token.value);
  const { id, answer, hint } = token.cloze;
  const hintAttr = hint ? ` data-cloze-hint="${escapeAttr(hint)}"` : "";
  // Inside a code span the answer is code too, so it is not read as Markdown.
  const body = literal ? escapeHtml(rawText(answer, tokens)) : restoreTokens(clozeBodyToHtml(answer), tokens);
  const n = Number.parseInt(String(id).replace(/^c/i, ""), 10) || 1;
  return `<span data-cloze-id="${id}" data-cloze-n="${n}" class="${clozeClassName(id)}"${hintAttr}>${body}</span>`;
}

function latexInlineToHtml(raw: string): string {
  const formula = raw.replace(/^\$|\$$/g, "");
  return `<span data-type="latex-inline" data-latex-formula="${escapeAttr(formula)}"></span>`;
}

function latexBlockToHtml(raw: string): string {
  const formula = raw.replace(/^\$\$|\$\$$/g, "").trim();
  return `<div data-type="latex-block" data-latex-formula="${escapeAttr(formula)}"></div>`;
}

/** What surrounds a placeholder in the rendered HTML. */
function placeholderContext(html: string, offset: number): "tag" | "pre" | "code" | null {
  const before = html.slice(0, offset);
  if (before.lastIndexOf("<") > before.lastIndexOf(">")) return "tag";
  if (before.lastIndexOf("<pre") > before.lastIndexOf("</pre>")) return "pre";
  if (before.lastIndexOf("<code") > before.lastIndexOf("</code>")) return "code";
  return null;
}

/**
 * Put each placeholder back as its HTML. Code is literal, so a formula in a
 * code span and anything in a code block (or in a tag's attribute) come back
 * as the text that was written; a deletion in a code span keeps its mark.
 */
function restoreTokens(html: string, tokens: Token[]): string {
  return html.replace(PLACEHOLDER, (match, index: string, offset: number) => {
    const token = tokens[Number(index)];
    if (!token) return match;
    const context = placeholderContext(html, offset);
    if (context === "tag") return escapeAttr(token.value);
    if (context === "pre" || (context === "code" && token.type !== "cloze")) return escapeHtml(token.value);
    if (token.type === "cloze") return clozeToHtml(token, tokens, context === "code");
    return token.type === "latexBlock" ? latexBlockToHtml(token.value) : latexInlineToHtml(token.value);
  });
}

const IMG_TAG = /(<img\b(?:"[^"]*"|[^">])*>)/i;

/** Every tag opened in `html` is closed in it. */
function isBalanced(html: string): boolean {
  const opened = html.match(/<[a-z][^>]*>/gi)?.filter((tag) => !/^<(?:br|img|hr)\b/i.test(tag)).length ?? 0;
  return opened === (html.match(/<\/[a-z][^>]*>/gi)?.length ?? 0);
}

/** A paragraph holding pictures, as the pictures and the text around them. */
function splitAtImages(paragraph: string, inner: string): string {
  const parts = inner.split(IMG_TAG);
  // A picture inside a cloze or a link stays where it is.
  if (parts.length < 3 || !parts.every(isBalanced)) return paragraph;
  return parts
    .map((part, index) => {
      if (index % 2 === 1) return part;
      const text = part.replace(/^(?:\s|<br\s*\/?>)+|(?:\s|<br\s*\/?>)+$/gi, "");
      return text ? `<p>${text}</p>` : "";
    })
    .join("");
}

/**
 * marked wraps a lone <audio> tag, a picture, and the placeholder of a lone
 * `$$…$$` in a paragraph; all are blocks in the editor, so unwrap them to
 * avoid an empty paragraph.
 */
function unwrapBlockMedia(html: string): string {
  return html
    .replace(
      /<p>\s*(<audio\b[^>]*>(?:\s*<\/audio>)?|<div data-type="latex-block"[^>]*><\/div>)\s*<\/p>/gi,
      "$1",
    )
    .replace(/<p>((?:(?!<\/p>)[\s\S])*?<img\b(?:(?!<\/p>)[\s\S])*)<\/p>/gi, splitAtImages);
}

export function markdownToRichTextJson(markdown: string): JSONContent {
  const { tokens, stripped } = tokenizeProtected(markdown.trim());
  const html = marked.parse(stripped, { async: false }) as string;
  return htmlToRichTextJson(unwrapBlockMedia(restoreTokens(html, tokens)));
}

/** Detect clipboard text that should be converted via the Markdown/LaTeX pipeline. */
export const MARKDOWN_PASTE_PATTERN =
  /(\*\*|__|\{\{c\d+::|\$\$|\$[^$\n]+\$|^#{1,3}\s|^\s*[-*+]\s|^\s*\d+\.\s|`[^`]+`)/m;

export function looksLikeMarkdownPaste(text: string): boolean {
  return MARKDOWN_PASTE_PATTERN.test(text);
}

export function markdownToRichText(markdown: string): CardRichTextContent {
  const json = markdownToRichTextJson(markdown);
  return buildCardRichTextContent(json);
}

export function buildCardRichTextContent(json: JSONContent): CardRichTextContent {
  return {
    json,
    html: richTextToHtml(json),
    markdown: richTextToMarkdown(json),
    plainText: richTextToPlainText(json),
  };
}

export function normalizeEditorValue(
  value: string | CardRichTextContent | null | undefined,
): CardRichTextContent {
  if (!value) {
    const json = { type: "doc", content: [{ type: "paragraph" }] } satisfies JSONContent;
    return buildCardRichTextContent(json);
  }
  if (typeof value === "string") {
    if (!value.trim()) return buildCardRichTextContent({ type: "doc", content: [{ type: "paragraph" }] });
    return markdownToRichText(value);
  }
  return value;
}
