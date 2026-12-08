/**
 * Inline formatting in card text, for the phone's native Text renderer.
 *
 * Card text is Markdown that may carry raw HTML (see @deephaus/rich-text
 * `richTextToMarkdown`): the editor writes `**bold**`, `*italic*`, `~~strike~~`,
 * `<u>`, `<sup>`, `<sub>` and `<span style="color:…">`, and Anki imports bring
 * `<b>`, `<i>`, `<br>` and friends, often inside a deletion
 * (`{{c1::<u>**P**</u>urkinje}}`). The web runs all of this through `marked`;
 * this covers the inline subset so none of it shows as raw markup.
 *
 * Links (`[text](url)`, or `<a href>` from older imports) become a `link` mark
 * carrying the address, but only a safe http(s) or mailto one: anything else
 * shows as its text.
 */

import { safeLinkHref } from "@deephaus/shared";

export type InlineMarks = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  sup?: boolean;
  sub?: boolean;
  color?: string;
  /** A safe http(s) or mailto address the text links to. */
  link?: string;
};

export type InlineRun = { text: string; marks: InlineMarks };

const HTML_MARKS: Record<string, keyof InlineMarks> = {
  b: "bold",
  strong: "bold",
  i: "italic",
  em: "italic",
  u: "underline",
  ins: "underline",
  s: "strike",
  strike: "strike",
  del: "strike",
  sup: "sup",
  sub: "sub",
};

/** Wrappers that carry no formatting we draw (or only a colour): unwrapped. */
const PASS_THROUGH_TAGS = new Set(["span", "font", "div", "p", "small", "big", "mark"]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body: string) => {
    if (body[0] === "#") {
      const code =
        body[1] === "x" || body[1] === "X"
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

function colorFromAttributes(attributes: string): string | undefined {
  const style = /style\s*=\s*["']([^"']*)["']/i.exec(attributes)?.[1];
  const fromStyle = style ? /(?:^|;)\s*color\s*:\s*([^;]+)/i.exec(style)?.[1] : undefined;
  const fromFont = /\bcolor\s*=\s*["']?([#\w(),.\s%]+?)["']?(?:\s|$)/i.exec(attributes)?.[1];
  const color = (fromStyle ?? fromFont)?.trim();
  // Only plain colour values: never pass arbitrary CSS through to a style.
  return color && /^(#[0-9a-f]{3,8}|[a-z]+|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%deg]+\))$/i.test(color)
    ? color
    : undefined;
}

type Match = { index: number; length: number; inner: string; marks: InlineMarks } | {
  index: number;
  length: number;
  text: string;
};

const OPEN_TAG = /<([a-z][a-z0-9]*)\b([^<>]*)>/gi;

/** An address may hold one level of balanced parentheses, as older cards wrote `Set_(mathematics)`. */
export const LINK_DESTINATION = String.raw`[^()\s]*(?:\([^()\s]*\)[^()\s]*)*`;
/** `[text](url)`, text with `\[`, `\]`, `\\` escaped (see @deephaus/shared escapeMarkdownLinkText). */
export const MARKDOWN_LINK = String.raw`\[((?:\\.|[^\]\\\n])+)\]\((${LINK_DESTINATION})\)`;

function hrefFromAttributes(attributes: string): string | undefined {
  const raw = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attributes);
  const href = raw ? decodeEntities(raw[1] ?? raw[2] ?? raw[3] ?? "") : "";
  return safeLinkHref(href) ?? undefined;
}

/** The closing tag that matches the open tag ending at `from`, minding nesting. */
function findClose(text: string, tag: string, from: number): { start: number; end: number } | null {
  const pattern = new RegExp(`<(/?)${tag}\\b[^<>]*>`, "gi");
  pattern.lastIndex = from;
  let depth = 1;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    depth += match[1] ? -1 : 1;
    if (depth === 0) return { start: match.index, end: match.index + match[0].length };
  }
  return null;
}

function nextMatch(text: string, from: number): Match | null {
  const candidates: Match[] = [];

  const markdown: [RegExp, InlineMarks][] = [
    [/\*\*(?=\S)([\s\S]+?)\*\*/g, { bold: true }],
    [/__(?=\S)([\s\S]+?)__(?!\w)/g, { bold: true }],
    [/~~(?=\S)([\s\S]+?)~~/g, { strike: true }],
    [/(?<![*\\])\*(?=[^\s*])([^*\n]+?)\*(?!\*)/g, { italic: true }],
    [/(?<![\w\\])_(?=[^\s_])([^_\n]+?)_(?!\w)/g, { italic: true }],
  ];
  for (const [pattern, marks] of markdown) {
    pattern.lastIndex = from;
    const match = pattern.exec(text);
    if (match) candidates.push({ index: match.index, length: match[0].length, inner: match[1] ?? "", marks });
  }

  // Not an image (`![…](…)`) and not an escaped bracket.
  const link = new RegExp(String.raw`(?<![!\\])${MARKDOWN_LINK}`, "g");
  link.lastIndex = from;
  const linkMatch = link.exec(text);
  if (linkMatch) {
    const href = safeLinkHref(linkMatch[2]);
    candidates.push({
      index: linkMatch.index,
      length: linkMatch[0].length,
      inner: linkMatch[1] ?? "",
      marks: href ? { link: href } : {},
    });
  }

  const br = /<br\s*\/?>/gi;
  br.lastIndex = from;
  const brMatch = br.exec(text);
  if (brMatch) candidates.push({ index: brMatch.index, length: brMatch[0].length, text: "\n" });

  const escaped = /\\([\\`*_{}[\]()#+\-.!~<>|$])/g;
  escaped.lastIndex = from;
  const escapedMatch = escaped.exec(text);
  if (escapedMatch) {
    candidates.push({ index: escapedMatch.index, length: 2, text: escapedMatch[1] ?? "" });
  }

  const before = candidates.reduce((min, candidate) => Math.min(min, candidate.index), text.length);
  OPEN_TAG.lastIndex = from;
  for (let open = OPEN_TAG.exec(text); open && open.index < before; open = OPEN_TAG.exec(text)) {
    const tag = open[1]!.toLowerCase();
    const mark = HTML_MARKS[tag];
    if (!mark && tag !== "a" && !PASS_THROUGH_TAGS.has(tag)) continue;
    const openEnd = open.index + open[0].length;
    const close = findClose(text, tag, openEnd);
    if (!close) continue;
    const color = colorFromAttributes(open[2] ?? "");
    const href = tag === "a" ? hrefFromAttributes(open[2] ?? "") : undefined;
    candidates.push({
      index: open.index,
      length: close.end - open.index,
      inner: text.slice(openEnd, close.start),
      marks: {
        ...(mark ? { [mark]: true } : null),
        ...(color ? { color } : null),
        ...(href ? { link: href } : null),
      },
    });
    break;
  }

  let best: Match | null = null;
  for (const candidate of candidates) {
    if (!best || candidate.index < best.index) best = candidate;
  }
  return best;
}

function parse(text: string, marks: InlineMarks, out: InlineRun[], depth: number) {
  const push = (value: string) => {
    if (!value) return;
    const last = out[out.length - 1];
    if (last && sameMarks(last.marks, marks)) last.text += value;
    else out.push({ text: value, marks });
  };
  if (depth > 12) {
    push(decodeEntities(text));
    return;
  }
  let from = 0;
  for (let match = nextMatch(text, from); match; match = nextMatch(text, from)) {
    push(decodeEntities(text.slice(from, match.index)));
    if ("text" in match) push(match.text);
    else parse(match.inner, { ...marks, ...match.marks }, out, depth + 1);
    from = match.index + match.length;
  }
  push(decodeEntities(text.slice(from)));
}

function sameMarks(a: InlineMarks, b: InlineMarks): boolean {
  return (
    !!a.bold === !!b.bold &&
    !!a.italic === !!b.italic &&
    !!a.underline === !!b.underline &&
    !!a.strike === !!b.strike &&
    !!a.sup === !!b.sup &&
    !!a.sub === !!b.sub &&
    a.color === b.color &&
    a.link === b.link
  );
}

/** `text` split into runs of the same formatting, markup removed. */
export function parseInlineMarkup(text: string): InlineRun[] {
  const out: InlineRun[] = [];
  parse(text, {}, out, 0);
  return out;
}

/** `text` with its inline markup removed, for previews and accessibility labels. */
export function inlineMarkupToPlainText(text: string): string {
  return parseInlineMarkup(text)
    .map((run) => run.text)
    .join("");
}
