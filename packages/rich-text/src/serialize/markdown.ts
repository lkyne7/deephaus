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

function applyMarks(text: string, marks: JSONContent["marks"] = []): string {
  const has = (name: string) => marks.some((mark) => mark.type === name);
  let out = has("code") ? text : escapeCardText(text);

  if (has("code")) out = `\`${out}\``;
  if (has("bold")) out = `**${out}**`;
  if (has("italic")) out = `*${out}*`;
  if (has("strike")) out = `~~${out}~~`;
  if (has("underline")) out = `<u>${out}</u>`;
  if (has("superscript")) out = `<sup>${out}</sup>`;
  if (has("subscript")) out = `<sub>${out}</sub>`;
  const color = marks.find((mark) => mark.type === "textStyle")?.attrs?.color;
  if (typeof color === "string" && color) {
    out = `<span style="color:${color}">${out}</span>`;
  }
  if (has("link")) {
    // An unsafe address (javascript:, data:, …) is dropped and the text kept.
    const href = safeLinkHref(marks.find((mark) => mark.type === "link")?.attrs?.href);
    if (href) out = `[${escapeMarkdownLinkText(out)}](${markdownLinkDestination(href)})`;
  }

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

/**
 * Consecutive text nodes that share one cloze deletion (same id and hint) are
 * emitted as a single `{{cN::...}}` so inline styling inside the deletion —
 * e.g. a bold/underlined cue letter — does not split it into several blanks.
 */
function serializeInline(nodes: JSONContent[] | undefined): string {
  if (!nodes?.length) return "";
  const out: string[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]!;
    const codeRun = isCodeText(node) ? serializeCodeRunWithCloze(nodes, i) : null;
    if (codeRun) {
      out.push(codeRun.text);
      i = codeRun.end - 1;
      continue;
    }
    const cloze = clozeMarkOf(node);
    if (cloze) {
      let inner = "";
      let j = i;
      while (j < nodes.length) {
        const next = clozeMarkOf(nodes[j]!);
        if (!next || next.id !== cloze.id || next.hint !== cloze.hint) break;
        inner +=
          nodes[j]!.type === "latexInline"
            ? latexInlineSource(nodes[j]!)
            : applyMarks(nodes[j]!.text ?? "", withoutCloze(nodes[j]!.marks));
        j += 1;
      }
      out.push(clozeToMarkdown(inner, cloze.id, cloze.hint));
      i = j - 1;
      continue;
    }
    if (node.type === "text") out.push(applyMarks(node.text ?? "", node.marks));
    else if (node.type === "hardBreak") out.push("  \n");
    else if (node.type === "latexInline") out.push(latexInlineSource(node));
  }
  return out.join("");
}

function serializeBlock(node: JSONContent): string {
  switch (node.type) {
    case "paragraph":
      // Text that opens a line with `>` (">90%") is written `&gt;`: left as it
      // is, it would be read back as a quotation and lose the character.
      return `${serializeInline(node.content).replace(/(^| {2}\n)([ \t]*)>/g, "$1$2&gt;")}\n\n`;
    case "heading": {
      const level = Number(node.attrs?.level ?? 2);
      const prefix = "#".repeat(Math.min(Math.max(level, 2), 3));
      return `${prefix} ${serializeInline(node.content)}\n\n`;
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
          .join("\n") + "\n\n"
      );
    case "codeBlock": {
      const language = typeof node.attrs?.language === "string" ? node.attrs.language : "";
      return `\`\`\`${language}\n${node.content?.map((n) => n.text ?? "").join("") ?? ""}\n\`\`\`\n\n`;
    }
    case "bulletList":
      return (
        node.content
          ?.map((item) => `- ${serializeListItem(item)}`)
          .join("\n") + "\n\n"
      );
    case "taskList":
      return (
        node.content
          ?.map((item) => `- [${item.attrs?.checked ? "x" : " "}] ${serializeListItem(item)}`)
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
    case "orderedList":
      return (
        node.content
          ?.map((item, index) => `${index + 1}. ${serializeListItem(item)}`)
          .join("\n") + "\n\n"
      );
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

function serializeListItem(item: JSONContent): string {
  return item.content?.map((child) => serializeBlock(child).trim()).join(" ") ?? "";
}

export function richTextToMarkdown(json: JSONContent): string {
  const body = json.content?.map(serializeBlock).join("") ?? "";
  return body.replace(/\n{3,}/g, "\n\n").trim();
}
