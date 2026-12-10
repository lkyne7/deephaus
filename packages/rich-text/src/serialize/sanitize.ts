import {
  MAX_IMAGE_DISPLAY_WIDTH,
  clampImageDisplayWidth,
  normalizeImageAspectRatio,
  safeLinkHref,
} from "@deephaus/shared";

/**
 * Server/browser-safe HTML sanitizer (no jsdom).
 * Used before any read-only card HTML is inserted into the DOM.
 */
const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "sup",
  "sub",
  "code",
  "pre",
  "blockquote",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "ul",
  "ol",
  "li",
  "h1",
  "h2",
  "h3",
  "a",
  "img",
  "audio",
  "span",
  "div",
  "input",
  "label",
  "math",
  "semantics",
  "mrow",
  "mi",
  "mo",
  "mn",
  "msup",
  "msub",
  "mfrac",
  "mroot",
  "msqrt",
  "mtable",
  "mtr",
  "mtd",
  "annotation",
  // What KaTeX draws instead of setting in type: reaction and vector arrows,
  // square-root signs, braces, wide hats, strike-through lines.
  "svg",
  "path",
  "line",
]);

const GLOBAL_ALLOWED_ATTRS = new Set(["class", "aria-hidden"]);
const TAG_ALLOWED_ATTRS: Record<string, Set<string>> = {
  // `target` and `rel` are written by the sanitizer itself, never copied.
  a: new Set(["href"]),
  img: new Set([
    "src",
    "alt",
    "data-display-width",
    "data-aspect-ratio",
    "style",
  ]),
  audio: new Set(["src", "title", "controls", "preload"]),
  span: new Set([
    "data-cloze-id",
    "data-cloze-n",
    "data-cloze-hint",
    "data-cloze-revealed",
    "data-cloze-next",
    "data-type",
    "data-latex-formula",
    "style",
  ]),
  div: new Set(["data-type", "data-latex-formula", "data-emoji", "data-open", "style"]),
  ul: new Set(["data-type"]),
  li: new Set(["data-type", "data-checked"]),
  input: new Set(["type", "checked", "disabled"]),
  ol: new Set(["start"]),
  th: new Set(["colspan", "rowspan", "colwidth"]),
  td: new Set(["colspan", "rowspan", "colwidth"]),
  annotation: new Set(["encoding"]),
  // Geometry only: no href, no handlers, and no way to bring in other content.
  svg: new Set(["xmlns", "width", "height", "viewbox", "preserveaspectratio", "style"]),
  path: new Set(["d"]),
  line: new Set(["x1", "y1", "x2", "y2", "stroke-width"]),
};

/** Drawing elements KaTeX writes self-closed; written back with an end tag. */
const SVG_SHAPES = new Set(["path", "line"]);

const TAG_START = /<\/?([a-zA-Z0-9:-]+)/g;

/**
 * True when a link or media address would run script (or, for media, is inline
 * data). Read the way a browser reads it: character references decoded, then
 * whitespace and control characters dropped, so `java&#09;script:` and
 * `&#106;avascript&colon;` are caught too.
 */
function isUnsafeUrl(value: string, allowData: boolean): boolean {
  const scheme = value
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16) || 0))
    .replace(/&#(\d+);?/g, (_m, code: string) => String.fromCharCode(Number.parseInt(code, 10) || 0))
    .replace(/&(colon|tab|newline);/gi, (_m, name: string) => (name.toLowerCase() === "colon" ? ":" : ""))
    .replace(/[\u0000- ]/g, "")
    .toLowerCase();
  return scheme.startsWith("javascript:") || scheme.startsWith("vbscript:") || (!allowData && scheme.startsWith("data:"));
}

function isAllowedAttr(tag: string, attrName: string): boolean {
  const name = attrName.toLowerCase();
  if (GLOBAL_ALLOWED_ATTRS.has(name)) return true;
  return TAG_ALLOWED_ATTRS[tag]?.has(name) ?? false;
}

function responsiveImageStyle(displayWidth: number, aspectRatio: number | null): string {
  return [
    `width: ${displayWidth}%`,
    "max-width: 100%",
    "height: auto",
    aspectRatio == null ? null : `aspect-ratio: ${aspectRatio}`,
  ]
    .filter(Boolean)
    .join("; ");
}

function sanitizeImageStyle(style: string): string | null {
  let width: number | null = null;
  let maxWidth = false;
  let autoHeight = false;
  let aspectRatio: number | null = null;

  for (const declaration of style.split(";")) {
    const colon = declaration.indexOf(":");
    if (colon < 0) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).trim().toLowerCase();
    if (property === "width" && /^\d+(?:\.\d+)?%$/.test(value)) {
      width = clampImageDisplayWidth(value);
    } else if (property === "max-width" && value === "100%") {
      maxWidth = true;
    } else if (property === "height" && value === "auto") {
      autoHeight = true;
    } else if (property === "aspect-ratio") {
      aspectRatio = normalizeImageAspectRatio(value);
    }
  }

  if (width == null && aspectRatio == null) return null;
  return [
    width == null ? null : `width: ${width}%`,
    maxWidth ? "max-width: 100%" : null,
    autoHeight ? "height: auto" : null,
    aspectRatio == null ? null : `aspect-ratio: ${aspectRatio}`,
  ]
    .filter(Boolean)
    .join("; ");
}

function sanitizeTag(tagName: string, attrs: string, closing: boolean): string {
  if (!ALLOWED_TAGS.has(tagName)) return "";

  // A shape is closed where it opens, so nothing can be nested inside one.
  if (closing) return SVG_SHAPES.has(tagName) ? "" : `</${tagName}>`;

  const allowedAttrs: string[] = [];
  let imageDisplayWidth: number | null = null;
  let imageAspectRatio: number | null = null;
  let imageStyle: string | null = null;
  const attrPattern = /([a-zA-Z0-9:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let match: RegExpExecArray | null;
  while ((match = attrPattern.exec(attrs)) !== null) {
    const attrName = match[1];
    const value = match[3] ?? match[4] ?? match[5] ?? "";
    if (!isAllowedAttr(tagName, attrName)) continue;
    const lowerName = attrName.toLowerCase();
    // A link may only go to a web page or an email address.
    if (lowerName === "href" && safeLinkHref(value) == null) continue;
    if (lowerName === "src" && isUnsafeUrl(value, false)) continue;
    if (lowerName === "start" && !/^\d{1,9}$/.test(value)) continue;
    if (tagName === "img" && lowerName === "data-display-width") {
      imageDisplayWidth = clampImageDisplayWidth(value);
      continue;
    }
    if (tagName === "img" && lowerName === "data-aspect-ratio") {
      imageAspectRatio = normalizeImageAspectRatio(value);
      continue;
    }
    if (tagName === "img" && lowerName === "style") {
      imageStyle = sanitizeImageStyle(value);
      continue;
    }
    // `<` and `>` are escaped too, so a value can never close its tag or open another.
    const safeValue = value.replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    allowedAttrs.push(`${attrName}="${safeValue}"`);
  }

  if (tagName === "img") {
    if (imageDisplayWidth != null) {
      allowedAttrs.push(`data-display-width="${imageDisplayWidth}"`);
    }
    if (imageAspectRatio != null) {
      allowedAttrs.push(`data-aspect-ratio="${imageAspectRatio}"`);
    }
    const controlledStyle =
      imageDisplayWidth != null || imageAspectRatio != null
        ? responsiveImageStyle(
            imageDisplayWidth ?? MAX_IMAGE_DISPLAY_WIDTH,
            imageAspectRatio,
          )
        : imageStyle;
    if (controlledStyle) allowedAttrs.push(`style="${controlledStyle}"`);
  }

  if (tagName === "a" && allowedAttrs.some((attr) => attr.startsWith("href="))) {
    // Card links open in a new tab (the desktop app sends that to the system
    // browser) and give the page they open no handle back to the app.
    allowedAttrs.push('target="_blank"', 'rel="noopener noreferrer"');
  }

  const end = SVG_SHAPES.has(tagName) ? `></${tagName}>` : ">";
  return allowedAttrs.length > 0
    ? `<${tagName} ${allowedAttrs.join(" ")}${end}`
    : `<${tagName}${end}`;
}

/**
 * Index of the `>` that ends a tag whose attributes start at `from`, or -1.
 * A `>` inside a quoted value (a formula such as `p > 0.05`, a cloze hint) is
 * part of the value. With an unclosed quote the tag ends at its first `>`.
 */
function tagEndIndex(html: string, from: number): number {
  let quote: string | null = null;
  for (let i = from; i < html.length; i += 1) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return html.indexOf(">", from);
}

/**
 * Only text between tags is copied from the input. Every tag is written again
 * from scratch: its name if it is on the allow-list (otherwise nothing), then
 * each allowed attribute with its value quoted and escaped. So an `on…`
 * handler, an unknown attribute or a script address cannot come through, in
 * whatever quoting it was written, and there is no need to search the whole
 * document for handler-like text first. (That search used to run, and deleted
 * ordinary card text such as "onset = 2 days".) A tag that is never closed is
 * kept as text, so nothing after it can complete it.
 */
export function sanitizeCardHtml(html: string): string {
  let out = "";
  let from = 0;
  TAG_START.lastIndex = 0;
  for (let start = TAG_START.exec(html); start; start = TAG_START.exec(html)) {
    const attrsStart = start.index + start[0].length;
    const end = tagEndIndex(html, attrsStart);
    if (end < 0) {
      return out + html.slice(from, start.index) + html.slice(start.index).replace(/</g, "&lt;");
    }
    const tagName = start[1].toLowerCase();
    out += html.slice(from, start.index);
    out +=
      tagName === "br"
        ? "<br>"
        : sanitizeTag(tagName, html.slice(attrsStart, end), start[0].startsWith("</"));
    from = end + 1;
    TAG_START.lastIndex = from;
  }
  return out + html.slice(from);
}
