import { LINK_DESTINATION, parseInlineMarkup, type InlineMarks } from "./inline-markup";

// `$…$` and `$$…$$` mirror @deephaus/rich-text's markdown parser. RichCardContent lifts
// `$$…$$` onto its own line first; anywhere else (list rows) it renders inline.
// A deletion's answer may hold whole `[text](url)` links, whose address has a colon.
const ANSWER_LINK = String.raw`\[(?:\\.|[^\]\\\n])+\]\(${LINK_DESTINATION}\)`;
const TOKEN_PATTERN = new RegExp(
  [
    String.raw`\{\{c(\d+)::((?:${ANSWER_LINK}|[^:}])*)(?:::([^}]*))?\}\}`,
    // `\$` is a dollar sign. A `$` before a digit opens a formula only when its closing
    // `$` hugs the formula and starts no price: `$12,000 a year and $5,000` is prices.
    String.raw`(?<![$\\])\$(?!\$)((?!\d)[^$\n]+?(?=\$(?!\$))|\d(?:[^$\n]*?[^\s$])?(?=\$(?![$\d])))\$`,
    String.raw`\$\$([\s\S]+?)\$\$`,
  ].join("|"),
  "g",
);

/** Stands in for a deletion or formula while the inline markup around it is read. */
const PLACEHOLDER = /\uE000(\d+)\uE001/g;

export type ClozeToken =
  | { kind: "math"; formula: string }
  | { kind: "cloze"; ord: number; answer: string; hint?: string };

export type ClozeSegment =
  | { kind: "text"; value: string; marks: InlineMarks }
  | (ClozeToken & { marks: InlineMarks });

/**
 * Deletions and formulas are lifted out first, so `**{{c1::x}}**` is a bold blank and
 * markup inside a deletion (`{{c1::<u>**P**</u>urkinje}}`, common in Anki decks) is
 * read with the answer instead of shown as written. Mirrors @deephaus/rich-text's
 * `markdownToRichTextJson`, which the web renders from.
 */
export function parseSegments(text: string): ClozeSegment[] {
  const tokens: ClozeToken[] = [];
  TOKEN_PATTERN.lastIndex = 0;
  const stripped = text.replace(
    TOKEN_PATTERN,
    (_match, ord?: string, answer?: string, hint?: string, inline?: string, block?: string) => {
      tokens.push(
        ord != null
          ? { kind: "cloze", ord: Number.parseInt(ord, 10), answer: answer ?? "", hint: hint || undefined }
          : { kind: "math", formula: inline ?? (block ?? "").trim() },
      );
      return `\uE000${tokens.length - 1}\uE001`;
    },
  );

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

/** Deletions numbered `ord` in `text`, each one step of a one-by-one card. */
export function countAskedClozes(text: string, ord: number): number {
  return parseSegments(text).filter((segment) => segment.kind === "cloze" && segment.ord === ord).length;
}
