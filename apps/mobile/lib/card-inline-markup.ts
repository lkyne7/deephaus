import { safeLinkHref } from "@deephaus/shared";

/**
 * The inline markup the phone draws from card text: cloze deletions, links,
 * bold and formulas. Mirrors what @deephaus/rich-text writes: a link is
 * `[text](url)` (text with `\[`, `\]`, `\\` escaped), and may sit inside a
 * deletion (`{{c1::[Ada](https://…)}}`) or bold.
 *
 * `$…$` and `$$…$$` mirror @deephaus/rich-text's markdown parser.
 * RichCardContent lifts `$$…$$` onto its own line first; anywhere else (list
 * rows) it renders inline.
 */
/** An address may hold one level of balanced parentheses, as older cards wrote `Set_(mathematics)`. */
const LINK_DESTINATION = String.raw`[^()\s]*(?:\([^()\s]*\)[^()\s]*)*`;
const LINK_SOURCE = String.raw`(?<!!)\[((?:\\.|[^\]\\\n])+)\]\((${LINK_DESTINATION})\)`;
const TOKEN_PATTERN = new RegExp(
  [
    // A deletion: its answer may hold whole links (whose address has colons).
    String.raw`\{\{c(\d+)::((?:\[(?:\\.|[^\]\\\n])+\]\(${LINK_DESTINATION}\)|[^:}])*)(?:::([^}]*))?\}\}`,
    LINK_SOURCE,
    String.raw`\*\*([^*]+)\*\*`,
    String.raw`(?<!\$)\$(?!\$)([^$\n]+?)\$(?!\$)`,
    String.raw`\$\$([\s\S]+?)\$\$`,
  ].join("|"),
  "g",
);

export type InlineSegment =
  | { kind: "text"; value: string }
  | { kind: "bold"; parts: InlineSegment[] }
  | { kind: "math"; formula: string }
  /** `href` is null when the address is not a safe http(s) or mailto link: the text shows plain. */
  | { kind: "link"; text: string; href: string | null }
  | {
      kind: "cloze";
      ord: number;
      /** The answer as plain text (link addresses dropped), for lists and blanks. */
      answer: string;
      /** The answer as drawn once shown, links included. */
      parts: InlineSegment[];
      hint?: string;
    };

function unescapeLinkText(text: string): string {
  return text.replace(/\\([\\[\]])/g, "$1");
}

/** Card text as inline segments. Deletions are only read at the top level. */
export function parseInlineSegments(text: string, clozes = true): InlineSegment[] {
  const segments: InlineSegment[] = [];
  let lastIndex = 0;
  const pattern = new RegExp(TOKEN_PATTERN.source, "g");

  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (match[1] != null && !clozes) continue;
    if (index > lastIndex) {
      segments.push({ kind: "text", value: text.slice(lastIndex, index) });
    }
    if (match[1] != null) {
      const parts = parseInlineSegments(match[2] ?? "", false);
      segments.push({
        kind: "cloze",
        ord: Number.parseInt(match[1], 10),
        answer: plainInlineText(parts),
        parts,
        hint: match[3] || undefined,
      });
    } else if (match[4] != null) {
      segments.push({ kind: "link", text: unescapeLinkText(match[4]), href: safeLinkHref(match[5]) });
    } else if (match[6] != null) {
      segments.push({ kind: "bold", parts: parseInlineSegments(match[6], false) });
    } else if (match[7] != null) {
      segments.push({ kind: "math", formula: match[7] });
    } else if (match[8] != null) {
      segments.push({ kind: "math", formula: match[8].trim() });
    }
    lastIndex = index + match[0].length;
  }

  if (lastIndex < text.length) {
    segments.push({ kind: "text", value: text.slice(lastIndex) });
  }

  return segments;
}

/** Segments as the words they show: links by their text, formulas as written. */
export function plainInlineText(segments: InlineSegment[]): string {
  return segments
    .map((segment) => {
      switch (segment.kind) {
        case "text":
          return segment.value;
        case "bold":
          return plainInlineText(segment.parts);
        case "math":
          return `$${segment.formula}$`;
        case "link":
          return segment.text;
        case "cloze":
          return segment.answer;
      }
    })
    .join("");
}

/** Distinct deletions in the order they first appear, for a list's answer column. */
export function clozeAnswers(text: string | null | undefined): { ord: number; answer: string }[] {
  const seen = new Map<number, string[]>();
  for (const segment of parseInlineSegments(text ?? "")) {
    if (segment.kind !== "cloze") continue;
    const answers = seen.get(segment.ord) ?? [];
    answers.push(segment.answer);
    seen.set(segment.ord, answers);
  }
  return [...seen].map(([ord, answers]) => ({ ord, answer: answers.join(" … ") }));
}
