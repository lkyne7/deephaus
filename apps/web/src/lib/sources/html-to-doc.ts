import "server-only";
import type { JSONContent } from "@tiptap/core";
import { type HTMLElement as ParsedElement, type Node as ParsedNode, parse } from "node-html-parser";

/**
 * Convert simple HTML (mammoth DOCX output) into a ProseMirror document for the
 * source-document editor. Runs server-side (TipTap's generateJSON needs a DOM,
 * so we parse with node-html-parser and map the handful of tags mammoth emits:
 * headings, paragraphs, lists, blockquotes, images, and inline bold/italic/link).
 */
export function htmlToSourceDoc(html: string): JSONContent {
  const root = parse(html, { blockTextElements: { script: false, style: false } });
  const content: JSONContent[] = [];
  for (const node of root.childNodes) {
    collectBlock(node, content);
  }
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

function isElement(node: ParsedNode): node is ParsedElement {
  return node.nodeType === ELEMENT_NODE;
}

function tagName(node: ParsedElement): string {
  return node.rawTagName?.toLowerCase() ?? "";
}

function headingLevel(tag: string): number | null {
  const match = tag.match(/^h([1-6])$/);
  if (!match) return null;
  return Math.min(3, Number(match[1]));
}

/** Append the block-level node(s) for an element into `out`. */
function collectBlock(node: ParsedNode, out: JSONContent[]): void {
  if (node.nodeType === TEXT_NODE) {
    const text = decodeEntities(node.rawText).trim();
    if (text) out.push({ type: "paragraph", content: [{ type: "text", text }] });
    return;
  }
  if (!isElement(node)) return;

  const tag = tagName(node);
  const level = headingLevel(tag);
  if (level) {
    const inline = collectInline(node, []);
    if (inline.length) out.push({ type: "heading", attrs: { level }, content: inline });
    return;
  }

  switch (tag) {
    case "p": {
      const imgs = directImages(node);
      const inline = collectInline(node, []);
      if (inline.length) out.push({ type: "paragraph", content: inline });
      // Images inside a paragraph become their own blocks (schema is block-level).
      for (const img of imgs) out.push(img);
      if (!inline.length && imgs.length === 0) out.push({ type: "paragraph" });
      return;
    }
    case "ul":
    case "ol": {
      const list = buildList(node, tag === "ol" ? "orderedList" : "bulletList");
      if (list) out.push(list);
      return;
    }
    case "blockquote": {
      const inner: JSONContent[] = [];
      for (const child of node.childNodes) collectBlock(child, inner);
      out.push({ type: "blockquote", content: inner.length ? inner : [{ type: "paragraph" }] });
      return;
    }
    case "img": {
      const img = imageNode(node);
      if (img) out.push(img);
      return;
    }
    case "br":
      return;
    case "table": {
      const caption = node.childNodes.find((child) => isElement(child) && tagName(child) === "caption");
      const inline = caption ? collectInline(caption, []) : [];
      if (inline.length) out.push({ type: "paragraph", content: inline });
      const rows = tableRows(node);
      if (rows.length) out.push({ type: "table", content: rows });
      return;
    }
    case "div":
    case "section":
    case "article": {
      for (const child of node.childNodes) collectBlock(child, out);
      return;
    }
    default: {
      const inline = collectInline(node, []);
      if (inline.length) out.push({ type: "paragraph", content: inline });
    }
  }
}

/** A table's rows, leaving out those of a table inside one of its cells. */
function tableRows(node: ParsedElement): JSONContent[] {
  const rows: JSONContent[] = [];
  for (const child of node.childNodes) {
    if (!isElement(child)) continue;
    const tag = tagName(child);
    if (tag === "thead" || tag === "tbody" || tag === "tfoot") rows.push(...tableRows(child));
    if (tag !== "tr") continue;
    const cells = child.childNodes.flatMap((cell): JSONContent[] => {
      if (!isElement(cell)) return [];
      const cellTag = tagName(cell);
      if (cellTag !== "td" && cellTag !== "th") return [];
      const attrs = { colspan: cellSpan(cell, "colspan"), rowspan: cellSpan(cell, "rowspan") };
      return [{ type: cellTag === "th" ? "tableHeader" : "tableCell", attrs, content: cellBlocks(cell) }];
    });
    if (cells.length) rows.push({ type: "tableRow", content: cells });
  }
  return rows;
}

function cellSpan(cell: ParsedElement, name: "colspan" | "rowspan"): number {
  const value = Number(cell.getAttribute(name));
  return Number.isInteger(value) && value > 1 && value <= 100 ? value : 1;
}

/** What a cell holds: its own blocks, or its text as one paragraph. */
function cellBlocks(cell: ParsedElement): JSONContent[] {
  const blocks: JSONContent[] = [];
  if (cell.childNodes.some((child) => isElement(child) && BLOCK_TAGS.has(tagName(child)))) {
    for (const child of cell.childNodes) collectBlock(child, blocks);
  } else {
    const inline = collectInline(cell, []);
    if (inline.length) blocks.push({ type: "paragraph", content: inline });
    blocks.push(...directImages(cell));
  }
  return blocks.length ? blocks : [{ type: "paragraph" }];
}

function buildList(node: ParsedElement, type: "bulletList" | "orderedList"): JSONContent | null {
  const items: JSONContent[] = [];
  for (const child of node.childNodes) {
    if (!isElement(child) || tagName(child) !== "li") continue;
    const itemContent: JSONContent[] = [];
    const inline = collectInline(child, [], { skipNestedLists: true });
    if (inline.length) itemContent.push({ type: "paragraph", content: inline });
    for (const grand of child.childNodes) {
      if (isElement(grand) && (tagName(grand) === "ul" || tagName(grand) === "ol")) {
        const nested = buildList(grand, tagName(grand) === "ol" ? "orderedList" : "bulletList");
        if (nested) itemContent.push(nested);
      }
    }
    if (itemContent.length === 0) itemContent.push({ type: "paragraph" });
    items.push({ type: "listItem", content: itemContent });
  }
  return items.length ? { type, content: items } : null;
}

/** Elements that start a line of their own. */
const BLOCK_TAGS = new Set(
  "address article aside blockquote caption center dd details div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header li main ol p pre section summary table tbody td tfoot th thead tr ul".split(
    " ",
  ),
);

type InlineOptions = { skipNestedLists?: boolean };

/** Flatten inline content of an element into ProseMirror text nodes with marks. */
function collectInline(
  node: ParsedNode,
  marks: JSONContent["marks"],
  options: InlineOptions = {},
): JSONContent[] {
  if (node.nodeType === TEXT_NODE) {
    const text = decodeEntities(node.rawText);
    if (!text) return [];
    return [{ type: "text", text, ...(marks && marks.length ? { marks } : {}) }];
  }
  if (!isElement(node)) return [];

  const tag = tagName(node);
  if (tag === "img") {
    return []; // handled as block-level
  }
  if (options.skipNestedLists && (tag === "ul" || tag === "ol")) {
    return [];
  }
  if (tag === "br") {
    return [{ type: "hardBreak" }];
  }

  const nextMarks = withMark(marks, node);
  const out: JSONContent[] = [];
  let afterBlock = false;
  for (const child of node.childNodes) {
    const block = isElement(child) && BLOCK_TAGS.has(tagName(child));
    const inner = collectInline(child, nextMarks, options);
    if (!inner.some((item) => item.type !== "text" || item.text?.trim())) {
      // The spaces between two blocks are only layout.
      if (!block && !afterBlock) out.push(...inner);
      continue;
    }
    // Two blocks inside one paragraph ("<li><p>a</p><p>b</p></li>") keep to their own lines.
    if ((block || afterBlock) && out.length && out[out.length - 1]!.type !== "hardBreak" && inner[0]!.type !== "hardBreak") {
      out.push({ type: "hardBreak" });
    }
    out.push(...inner);
    afterBlock = block;
  }
  return out;
}

function withMark(marks: JSONContent["marks"], node: ParsedElement): JSONContent["marks"] {
  const tag = tagName(node);
  const base = marks ? [...marks] : [];
  // The editor allows each mark once, and none beside code.
  if (base.some((mark) => mark.type === "code")) return base;
  if (tag === "code") return [{ type: "code" }];
  const add = (mark: (typeof base)[number]) => {
    if (!base.some((existing) => existing.type === mark.type)) base.push(mark);
  };
  if (tag === "strong" || tag === "b") add({ type: "bold" });
  else if (tag === "em" || tag === "i") add({ type: "italic" });
  else if (tag === "u") add({ type: "underline" });
  else if (tag === "s" || tag === "strike" || tag === "del") add({ type: "strike" });
  else if (tag === "a") {
    const href = node.getAttribute("href");
    if (href) add({ type: "link", attrs: { href } });
  }
  return base;
}

function directImages(node: ParsedElement): JSONContent[] {
  const imgs: JSONContent[] = [];
  for (const child of node.querySelectorAll("img")) {
    const img = imageNode(child);
    if (img) imgs.push(img);
  }
  return imgs;
}

function imageNode(node: ParsedElement): JSONContent | null {
  const src = node.getAttribute("src");
  if (!src) return null;
  const alt = node.getAttribute("alt") ?? "";
  return { type: "image", attrs: { src, alt, title: alt || null } };
}

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201C",
  rdquo: "\u201D",
  bull: "\u2022",
  middot: "\u00B7",
  deg: "\u00B0",
  plusmn: "\u00B1",
  times: "\u00D7",
  divide: "\u00F7",
  minus: "\u2212",
  micro: "\u00B5",
  copy: "\u00A9",
  reg: "\u00AE",
  trade: "\u2122",
  thinsp: "\u2009",
  ensp: "\u2002",
  emsp: "\u2003",
  larr: "\u2190",
  rarr: "\u2192",
  uarr: "\u2191",
  darr: "\u2193",
  harr: "\u2194",
  alpha: "\u03B1",
  beta: "\u03B2",
  gamma: "\u03B3",
  delta: "\u03B4",
  mu: "\u03BC",
};

/** A no-break space reads as a plain space in the editor; anything unknown stays as written. */
function codePoint(value: number, raw: string): string {
  if (!Number.isFinite(value) || value <= 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) return raw;
  if (value === 0xa0) return " ";
  return String.fromCodePoint(value);
}

/**
 * Decode HTML entities in one pass, so "&amp;lt;" becomes "&lt;" and not "<".
 * Numeric ones matter most: Wikipedia writes "PMC&#160;123" in every reference.
 */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (raw, body: string) => {
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X";
      return codePoint(parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10), raw);
    }
    return NAMED_ENTITIES[body] ?? raw;
  });
}
