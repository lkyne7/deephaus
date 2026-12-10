import {
  MAX_IMAGE_DISPLAY_WIDTH,
  clampImageDisplayWidth,
  escapeMarkdownLinkText,
  markdownLinkDestination,
  normalizeImageAspectRatio,
  safeLinkHref,
} from "@deephaus/shared";
import type { JSONContent } from "@tiptap/core";
import { clozeToMarkdown } from "../extensions/cloze.js";
import { formulaSources, lexInlineMarkdown } from "./from-markdown.js";

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Card text is Markdown that may carry raw HTML, so a typed `List<String>` would
 * be read back as an unknown `<string>` tag and vanish on the next load. Only a
 * `<` that could open a tag and a `&` that could start an entity are escaped;
 * `a < b` and `AT&T` stay as typed. Code spans are literal and left alone.
 */
export function escapeCardText(text: string): string {
  return text.replace(/&(?=#?[a-z0-9]+;)/gi, "&amp;").replace(/<(?=[a-z/!?])/gi, "&lt;");
}

const DELIMITERS = /[*_`~[]/g;

/**
 * Text that Markdown would read as formatting (`2*3*4`, `f[x](y)`, `__init__`)
 * is escaped; anything else is written as typed. Addresses are left whole,
 * since an escape inside one would become part of it.
 */
function escapeInlineSyntax(text: string, inLink: boolean, around: Around): string {
  let out = text;
  if (inLink) out = escapeMarkdownLinkText(text);
  // `\(x\)` would lose its backslashes. `\$` is how a dollar sign is typed.
  else if (!around.literal) out = text.replace(/\\(?=[!-#%-/:-@[-`{-~])/g, "\\\\");
  if (out.search(DELIMITERS) < 0) return out;
  const tokens = lexInlineMarkdown(out);
  const isAddress = (token: { type: string; raw: string }) => token.type === "link" && !token.raw.startsWith("[");
  const plain = tokens.every((token) => ["text", "escape", "html", "br"].includes(token.type) || isAddress(token));
  if (plain && !(around.escapeStars && out.includes("*"))) return out;
  return tokens
    .map((token) =>
      isAddress(token) || token.type === "escape" ? token.raw : token.raw.replace(DELIMITERS, "\\$&"),
    )
    .join("");
}

type Around = {
  /** What sits either side of a run of text, as Markdown will see it ("" at an edge). */
  before: string;
  after: string;
  /** The line has `$` signs that would pair up into a formula. */
  escapeDollars?: boolean;
  /** The line has bold or italic text, whose `*` a typed one could pair with. */
  escapeStars?: boolean;
  /** A plain cloze answer, which is read as written and not as Markdown. */
  literal?: boolean;
};

const WORD = /[^\s\p{P}\p{S}]/u;
const PUNCTUATION = /[\p{P}\p{S}]/u;

/**
 * Bold, italic and strike. Markdown only reads `**` beside a word, not beside
 * a space (`**bold **`) or between a letter and punctuation (`a**(b)**`), so
 * outer spaces are moved out and the tags are written where `**` would show.
 */
function wrapEmphasis(text: string, marks: { bold: boolean; italic: boolean; strike: boolean }, around: Around): string {
  if (!marks.bold && !marks.italic && !marks.strike) return text;
  const core = text.trim();
  if (!core) return text;
  const start = text.indexOf(core);
  const lead = text.slice(0, start);
  const trail = text.slice(start + core.length);
  const before = lead ? " " : around.before;
  const after = trail ? " " : around.after;
  const useTags =
    /[*~_\\]/.test(before) ||
    /[*~_]/.test(after) ||
    /^[*~_]|[*~_\\]$/.test(core) ||
    (PUNCTUATION.test(core[0]!) && WORD.test(before)) ||
    (PUNCTUATION.test(core[core.length - 1]!) && WORD.test(after));
  let out = core;
  if (marks.bold) out = useTags ? `<strong>${out}</strong>` : `**${out}**`;
  if (marks.italic) out = useTags ? `<em>${out}</em>` : `*${out}*`;
  if (marks.strike) out = useTags ? `<s>${out}</s>` : `~~${out}~~`;
  return `${lead}${out}${trail}`;
}

const TAG_MARKS = new Set(["underline", "superscript", "subscript", "link"]);

function isWrappedInTag(marks: JSONContent["marks"] = []): boolean {
  return marks.some((mark) => TAG_MARKS.has(mark.type) || (mark.type === "textStyle" && Boolean(mark.attrs?.color)));
}

function applyMarks(text: string, marks: JSONContent["marks"] = [], around: Around = { before: "", after: "" }): string {
  const has = (name: string) => marks.some((mark) => mark.type === name);
  // An unsafe address (javascript:, data:, …) is dropped and the text kept.
  const href = has("link") ? safeLinkHref(marks.find((mark) => mark.type === "link")?.attrs?.href) : null;
  let out = text;
  if (has("code")) {
    out = `\`${out}\``;
  } else {
    out = escapeInlineSyntax(escapeCardText(out), href != null, around);
    if (around.escapeDollars) out = out.replace(/(?<!\\)((?:\\\\)*)\$/g, "$1\\$");
  }

  // Inside a tag or link, `**` sits against its brackets and not the next word.
  out = wrapEmphasis(
    out,
    { bold: has("bold"), italic: has("italic"), strike: has("strike") },
    isWrappedInTag(marks) ? { before: "", after: "" } : around,
  );
  if (has("underline")) out = `<u>${out}</u>`;
  if (has("superscript")) out = `<sup>${out}</sup>`;
  if (has("subscript")) out = `<sub>${out}</sub>`;
  const color = marks.find((mark) => mark.type === "textStyle")?.attrs?.color;
  if (typeof color === "string" && color) {
    out = `<span style="color:${color}">${out}</span>`;
  }
  if (href) out = `[${out}](${markdownLinkDestination(href)})`;

  return out;
}

type ClozeMark = { id: string; hint: string | null };

function clozeMarkOf(node: JSONContent): ClozeMark | null {
  // A formula can sit inside a deletion: `{{c1::$x^2$}}`.
  if (node.type !== "text" && node.type !== "latexInline") return null;
  const mark = node.marks?.find((m) => m.type === "cloze");
  if (!mark) return null;
  return {
    id: String(mark.attrs?.id ?? "c1"),
    hint: typeof mark.attrs?.hint === "string" && mark.attrs.hint ? mark.attrs.hint : null,
  };
}

function withoutCloze(marks: JSONContent["marks"]): JSONContent["marks"] {
  return marks?.filter((mark) => mark.type !== "cloze");
}

/** An answer read as written: the same test `clozeBodyToHtml` makes. */
function isLiteralAnswer(nodes: JSONContent[]): boolean {
  return nodes.every(
    (node) => node.type !== "text" || (!withoutCloze(node.marks)?.length && !/[*_~<`&[]|::/.test(node.text ?? "")),
  );
}

function latexInlineSource(node: JSONContent): string {
  return `$${String(node.attrs?.formula ?? "")}$`;
}

function isCodeText(node: JSONContent | undefined): boolean {
  return node?.type === "text" && Boolean(node.marks?.some((mark) => mark.type === "code"));
}

function sameCloze(a: ClozeMark | null, b: ClozeMark | null): boolean {
  return a === b || (a != null && b != null && a.id === b.id && a.hint === b.hint);
}

/**
 * A code span that holds a deletion and more besides (`git {{c1::rebase}}`) is
 * written back as that one span. Returns null for any other run, including a
 * deletion that is code throughout, which is written `{{c1::`code`}}`.
 */
function serializeCodeRunWithCloze(
  nodes: JSONContent[],
  start: number,
): { text: string; end: number } | null {
  let end = start;
  while (isCodeText(nodes[end])) end += 1;
  const run = nodes.slice(start, end);
  const first = clozeMarkOf(run[0]!);
  if (!run.some((node) => clozeMarkOf(node)) || run.every((node) => sameCloze(clozeMarkOf(node), first))) {
    return null;
  }
  let text = "";
  for (let i = 0; i < run.length; i += 1) {
    const cloze = clozeMarkOf(run[i]!);
    let inner = "";
    let j = i;
    while (j < run.length && sameCloze(clozeMarkOf(run[j]!), cloze)) {
      inner += run[j]!.text ?? "";
      j += 1;
    }
    text += cloze ? clozeToMarkdown(inner, cloze.id, cloze.hint) : inner;
    i = j - 1;
  }
  return { text: `\`${text}\``, end };
}

/** Two formulas side by side would read as one `$$`, so a space goes between them. */
function endsInDollar(text: string): boolean {
  return /(?<!\\)\$$/.test(text);
}

/** The first character a node puts after the text before it. */
function firstCharacter(node: JSONContent | undefined): string {
  if (!node) return "";
  if (node.type !== "text") return node.type === "hardBreak" ? "\n" : "x";
  const text = node.text ?? "";
  if (/^\s/.test(text)) return " ";
  if (isWrappedInTag(node.marks)) return "<";
  if (node.marks?.some((mark) => ["bold", "italic", "strike"].includes(mark.type))) return "*";
  return isCodeText(node) ? "`" : text.slice(0, 1);
}

/**
 * Consecutive text nodes that share one cloze deletion (same id and hint) are
 * emitted as a single `{{cN::...}}` so inline styling inside the deletion —
 * e.g. a bold/underlined cue letter — does not split it into several blanks.
 */
function serializeInlineNodes(nodes: JSONContent[], escapeDollars: boolean): string {
  let out = "";
  // Markdown sees a deletion or a formula as one word.
  let before = "";
  const escapeStars = nodes.some((node) => node.marks?.some((mark) => mark.type === "bold" || mark.type === "italic"));
  const push = (text: string, asWord = false) => {
    if (!text) return;
    out += text;
    before = asWord ? "x" : text.slice(-1);
  };
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    const codeRun = isCodeText(node) ? serializeCodeRunWithCloze(nodes, i) : null;
    if (codeRun) {
      push(codeRun.text);
      i = codeRun.end - 1;
      continue;
    }
    const cloze = clozeMarkOf(node);
    if (cloze) {
      let inner = "";
      let innerBefore = "";
      let end = i;
      while (end < nodes.length && sameCloze(clozeMarkOf(nodes[end]!), cloze)) end += 1;
      const literal = isLiteralAnswer(nodes.slice(i, end));
      for (let j = i; j < end; j += 1) {
        const formula = nodes[j]!.type === "latexInline";
        let text = formula
          ? latexInlineSource(nodes[j]!)
          : applyMarks(nodes[j]!.text ?? "", withoutCloze(nodes[j]!.marks), {
              before: innerBefore,
              after: j + 1 < end ? firstCharacter(nodes[j + 1]) : "",
              escapeDollars,
              escapeStars,
              literal,
            });
        // `std::vector` as an answer is not "std" with the hint "vector".
        if (!formula && !isCodeText(nodes[j])) text = text.replace(/(?<!\{\{c\d+)::/g, ":&#58;");
        inner += formula && endsInDollar(inner) ? ` ${text}` : text;
        innerBefore = formula ? "x" : text.slice(-1);
      }
      push(clozeToMarkdown(inner, cloze.id, cloze.hint), true);
      i = end - 1;
      continue;
    }
    if (node.type === "text") {
      const next = nodes[i + 1];
      const after = next && clozeMarkOf(next) ? "x" : firstCharacter(next);
      push(applyMarks(node.text ?? "", node.marks, { before, after, escapeDollars, escapeStars }));
    } else if (node.type === "hardBreak") push("  \n");
    else if (node.type === "latexInline") push(`${endsInDollar(out) ? " " : ""}${latexInlineSource(node)}`, true);
  }
  return out;
}

function serializeInline(nodes: JSONContent[] | undefined): string {
  if (!nodes?.length) return "";
  const out = serializeInlineNodes(nodes, false);
  if (!nodes.some((node) => node.type === "text" && node.text?.includes("$"))) return out;
  // Dollar signs in the text that would pair up into a formula are escaped.
  const formulas = nodes.filter((node) => node.type === "latexInline").map(latexInlineSource);
  const read = formulaSources(out);
  const same = read.length === formulas.length && read.every((source, index) => source === formulas[index]);
  return same ? out : serializeInlineNodes(nodes, true);
}

/**
 * Text that opens a line the way a block does (">90%", "# of cells",
 * "1914. War begins", "+ charge") is escaped: left as it is, it would be read
 * back as a quotation, heading or list and lose those characters.
 */
function escapeLineStarts(text: string): string {
  return text
    .split("\n")
    .map((line) =>
      line
        .replace(/^([ \t]*)>/, "$1&gt;")
        .replace(/^([ \t]*)(?=#{1,6}(?:\s|$)|[-+](?:\s|$)|\*(?:\s|$)|-+\s*$|(?:[-*_]\s*){3,}$)/, "$1\\")
        .replace(/^([ \t]*\d{1,9})(?=[.)](?:\s|$))/, "$1\\")
        .replace(/^([ \t]*)=(?==*\s*$)/, "$1&#61;"),
    )
    .join("\n");
}

function serializeBlock(node: JSONContent): string {
  switch (node.type) {
    case "paragraph":
      return `${escapeLineStarts(serializeInline(node.content))}\n\n`;
    case "heading": {
      const level = Number(node.attrs?.level ?? 2);
      const prefix = "#".repeat(Math.min(Math.max(level, 2), 3));
      // A heading is one line of Markdown, so a line break in it is a tag.
      return `${prefix} ${serializeInline(node.content).replace(/ {2}\n/g, "<br>")}\n\n`;
    }
    case "blockquote":
      return (
        node.content
          ?.map((child) =>
            serializeBlock(child)
              .trimEnd()
              .split("\n")
              .map((line) => `> ${line}`)
              .join("\n"),
          )
          .join("\n>\n") + "\n\n"
      );
    case "codeBlock": {
      const language = typeof node.attrs?.language === "string" ? node.attrs.language : "";
      return `\`\`\`${language}\n${node.content?.map((n) => n.text ?? "").join("") ?? ""}\n\`\`\`\n\n`;
    }
    case "bulletList":
      return (
        node.content
          ?.map((item) => serializeListItem(item, "- "))
          .join("\n") + "\n\n"
      );
    case "taskList":
      return (
        node.content
          ?.map((item) => `- ${serializeListItem(item, `[${item.attrs?.checked ? "x" : " "}] `, 2)}`)
          .join("\n") + "\n\n"
      );
    case "callout": {
      const emoji = typeof node.attrs?.emoji === "string" && node.attrs.emoji ? `${node.attrs.emoji} ` : "";
      const inner = (node.content ?? [])
        .map((child) => serializeBlock(child).trimEnd())
        .join("\n");
      const quoted = inner.split("\n").map((line, index) =>
        index === 0 ? `> ${emoji}${line}` : `> ${line}`,
      );
      return `${quoted.join("\n")}\n\n`;
    }
    case "toggle":
      return node.content?.map(serializeBlock).join("") ?? "";
    case "toggleSummary":
      return `**${serializeInline(node.content)}**\n\n`;
    case "toggleContent":
      return node.content?.map(serializeBlock).join("") ?? "";
    case "orderedList": {
      const start = Number(node.attrs?.start ?? 1);
      const first = Number.isInteger(start) && start >= 0 ? start : 1;
      return (
        node.content
          ?.map((item, index) => serializeListItem(item, `${first + index}. `))
          .join("\n") + "\n\n"
      );
    }
    case "latexBlock":
      return `\n$$\n${String(node.attrs?.formula ?? "")}\n$$\n\n`;
    case "image": {
      const src = String(node.attrs?.src ?? "").trim();
      if (!src) return "";
      const alt = String(node.attrs?.alt ?? "image").replace(/[[\]]/g, "") || "image";
      const displayWidth = clampImageDisplayWidth(node.attrs?.displayWidth);
      const aspectRatio = normalizeImageAspectRatio(node.attrs?.aspectRatio);
      if (displayWidth !== MAX_IMAGE_DISPLAY_WIDTH || aspectRatio != null) {
        const style = [
          `width: ${displayWidth}%`,
          "max-width: 100%",
          "height: auto",
          aspectRatio == null ? null : `aspect-ratio: ${aspectRatio}`,
        ]
          .filter(Boolean)
          .join("; ");
        return `<img src="${escapeHtmlAttribute(src)}" alt="${escapeHtmlAttribute(
          alt,
        )}" data-display-width="${displayWidth}"${
          aspectRatio == null ? "" : ` data-aspect-ratio="${aspectRatio}"`
        } style="${style}">\n\n`;
      }
      return `![${alt}](${src})\n\n`;
    }
    case "audioClip": {
      const src = String(node.attrs?.src ?? "").trim();
      if (!src) return "";
      const title = String(node.attrs?.title ?? "").trim();
      const titleAttribute = title ? ` title="${escapeHtmlAttribute(title)}"` : "";
      return `<audio src="${escapeHtmlAttribute(src)}"${titleAttribute}></audio>\n\n`;
    }
    case "table":
      return `${serializeTable(node)}\n\n`;
    default:
      return node.content?.map(serializeBlock).join("") ?? "";
  }
}

function tableCellText(cell: JSONContent): string {
  return (cell.content ?? [])
    .map((child) =>
      child.type === "paragraph"
        ? serializeInline(child.content)
        : serializeBlock(child).trim(),
    )
    .join(" ")
    .replace(/\|/g, "\\|")
    .replace(/\n+/g, " ")
    .trim();
}

function serializeTable(table: JSONContent): string {
  const rows = (table.content ?? []).map((row) =>
    (row.content ?? []).map(tableCellText),
  );
  if (!rows.length) return "";
  const width = Math.max(...rows.map((row) => row.length));
  const normalized = rows.map((row) => [
    ...row,
    ...Array.from({ length: width - row.length }, () => ""),
  ]);
  const header = normalized[0]!;
  const divider = header.map(() => "---");
  return [header, divider, ...normalized.slice(1)]
    .map((row) => `| ${row.join(" | ")} |`)
    .join("\n");
}

/**
 * An item's first block follows its marker; the rest (a nested list, a second
 * paragraph) go on their own lines, indented so they stay part of the item.
 */
function serializeListItem(item: JSONContent, marker: string, indent = marker.length): string {
  let out = "";
  for (const child of item.content ?? []) {
    const text = serializeBlock(child).trim();
    if (!text) continue;
    if (!out) {
      out = text;
      continue;
    }
    const isList = ["bulletList", "orderedList", "taskList"].includes(child.type ?? "");
    out += (isList ? "\n" : "\n\n") + text.replace(/^(?=.)/gm, " ".repeat(indent));
  }
  return `${marker}${out}`;
}

export function richTextToMarkdown(json: JSONContent): string {
  const body = json.content?.map(serializeBlock).join("") ?? "";
  return body.replace(/\n{3,}/g, "\n\n").trim();
}
