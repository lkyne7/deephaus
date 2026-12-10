/**
 * Convert Anki note-field HTML into the lightweight markup DeepHaus stores.
 *
 * DeepHaus card text is mostly plain text plus:
 *   - Anki-style cloze: {{c1::answer}} / {{c1::answer::hint}}  (preserved as-is)
 *   - images as <img src="..."> or markdown ![alt](url)         (preserved/rewritten)
 *   - audio clips as <audio src="..."></audio>                   (preserved/rewritten)
 *
 * Anki fields are HTML, so we down-convert: block tags become newlines, <img>
 * and `[sound:...]` refs are kept as canonical markers (so media can be
 * rewritten to hosted URLs later), remaining tags are stripped, and entities
 * decoded. Superscripts and subscripts stay, since 10<sup>9</sup> is not 109.
 * Video is dropped. Links to web pages and email addresses become
 * Markdown links (`[text](url)`); any other anchor keeps only its text.
 */
import { escapeMarkdownLinkText, markdownLinkDestination, safeLinkHref } from "@deephaus/shared";
import { Lexer } from "marked";

/** Anki media files are often UUIDs (with or without an image extension). */
const UUID_MEDIA_FILENAME =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\.(?:jpe?g|png|gif|webp|svg|bmp|tiff?|avif|mp3|m4a|aac|ogg|oga|opus|wav|webm|flac))?$/i;

const IMAGE_EXT_GROUP = "(?:jpe?g|png|gif|webp|svg|bmp|tiff?|avif|mp3|m4a|aac|ogg|oga|opus|wav|webm|flac)";

const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  "#39": "'",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, body: string) => {
    const lower = body.toLowerCase();
    if (lower.startsWith("#x")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? safeFromCodePoint(code) : match;
    }
    if (lower.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? safeFromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[lower] ?? match;
  });
}

function safeFromCodePoint(code: number): string {
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

function normalizeCardTextWhitespace(text: string): string {
  return text
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const TRAILING_UUID_MEDIA_FILENAME = new RegExp(
  `\\s+[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\\.${IMAGE_EXT_GROUP})?\\s*$`,
  "i",
);
const WHITESPACE_CHAR = /\s/;

/**
 * A package's media names, indexed for lookup. Only whole filenames count: a
 * name without its extension (`heart` for `heart.jpg`) is usually a real word
 * of the card, and treating it as a leftover removed that word.
 */
interface MediaFilenameLookup {
  /** Size of the source collection when this was built, to notice additions. */
  sourceSize: number;
  exact: Set<string>;
  lower: Set<string>;
  /** Longest name, so only the tail of a line needs checking. */
  maxLength: number;
}

const NO_MEDIA_FILENAMES: MediaFilenameLookup = {
  sourceSize: 0,
  exact: new Set(),
  lower: new Set(),
  maxLength: 0,
};

/**
 * One lookup per filename collection. A large package has tens of thousands of
 * names and every card field is checked against them, so the index is built
 * once and reused instead of once per field.
 */
const lookupCache = new WeakMap<object, MediaFilenameLookup>();

function mediaFilenameLookup(
  source: { readonly size: number; keys(): Iterable<string> } | undefined,
): MediaFilenameLookup {
  if (!source || source.size === 0) return NO_MEDIA_FILENAMES;
  const cached = lookupCache.get(source);
  if (cached && cached.sourceSize === source.size) return cached;

  const lookup: MediaFilenameLookup = {
    sourceSize: source.size,
    exact: new Set(),
    lower: new Set(),
    maxLength: 0,
  };
  for (const name of source.keys()) {
    const token = name.trim();
    if (!token) continue;
    lookup.exact.add(token);
    lookup.lower.add(token.toLowerCase());
    if (token.length > lookup.maxLength) lookup.maxLength = token.length;
  }
  lookupCache.set(source, lookup);
  return lookup;
}

/**
 * Remove known media names from the end of a line: a name counts when
 * whitespace comes before it and nothing but whitespace after it. Names may
 * hold spaces, so every word boundary in the line's tail is tried, longest
 * candidate first.
 */
function stripTrailingMediaFilenames(line: string, lookup: MediaFilenameLookup): string {
  let cleaned = line;
  for (;;) {
    const end = cleaned.trimEnd().length;
    let cut = -1;
    for (let start = Math.max(1, end - lookup.maxLength); start < end; start += 1) {
      if (!WHITESPACE_CHAR.test(cleaned[start - 1]!) || WHITESPACE_CHAR.test(cleaned[start]!)) continue;
      if (lookup.lower.has(cleaned.slice(start, end).toLowerCase())) {
        cut = start;
        break;
      }
    }
    if (cut < 0) return cleaned;
    cleaned = cleaned.slice(0, cut).trimEnd();
  }
}

/**
 * Remove bare Anki media filenames left as plain text after HTML conversion.
 * Anki often duplicates the bundled filename next to `<img>` tags.
 */
export function stripAnkiMediaFilenameArtifacts(
  text: string,
  knownFilenames?: ReadonlySet<string>,
): string {
  return stripMediaFilenameArtifacts(text, mediaFilenameLookup(knownFilenames));
}

function stripMediaFilenameArtifacts(text: string, lookup: MediaFilenameLookup): string {
  if (!text) return "";

  const lines = text.split("\n");
  const kept: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      kept.push("");
      continue;
    }

    if (UUID_MEDIA_FILENAME.test(trimmed) || lookup.exact.has(trimmed)) {
      continue;
    }

    let cleaned = lookup.maxLength > 0 ? stripTrailingMediaFilenames(line, lookup) : line;
    cleaned = cleaned.replace(TRAILING_UUID_MEDIA_FILENAME, "");

    if (cleaned.trim()) kept.push(cleaned);
  }

  return normalizeCardTextWhitespace(kept.join("\n"));
}

// Private markers that carry structure through tag stripping and entity decoding.
const INLINE_MATH_OPEN = "\u0002";
const BLOCK_MATH_OPEN = "\u0004";
const MATH_CLOSE = "\u0003";
const MATH_SPAN = /([\u0002\u0004])([^\u0003]*)\u0003/g;
const FORMULA_SPAN = /\u0006(\d+)\u0006/g;
const ITEM_START = "\u0007";
const ITEM_END = "\u0008";
const ITEM_WITH_TEXT = /(\u0007(?:-|\d+\.))\s*(?=[^\s\u0007\u0008])/g;
const ITEM_WITHOUT_TEXT = /\u0007(?:-|\d+\.)\s*(?=[\u0007\u0008]|$)/g;

const LINK_OPEN = "\u000e";
const LINK_MID = "\u000f";
const LINK_SKIP = "\u0010";
const LINK_CLOSE = "\u0011";

/** `<sup>`, `</sup>`, `<sub>` and `</sub>`, carried through tag stripping. */
const SCRIPT_TAGS: Record<string, string> = {
  "\u0012": "<sup>",
  "\u0013": "</sup>",
  "\u0014": "<sub>",
  "\u0015": "</sub>",
};
const SCRIPT_MARKER = /[\u0012-\u0015]/g;

const MARKDOWN_SYNTAX = /[*_`~[]/g;
/** Media, formula and bullet markers inside a line, which are not its text. */
const LINE_MARKERS = /(\u0001[^\u0001]*\u0001|\u0006\d+\u0006|\u0007(?:-|\d+\.))/;

/**
 * Anki text is not Markdown: `__init__`, `2*3*4` and `# of cells` are what the
 * card says. A line Markdown would read differently has those characters
 * escaped. A line with a link is left, as its text is escaped with the link.
 */
function escapeMarkdownLine(line: string): string {
  let out = line.replace(/^([ \t]*)(?=#{1,6}[ \t])/, "$1\\");
  if (out.search(MARKDOWN_SYNTAX) < 0 || /[\u000e\u0010]/.test(out)) return out;
  const parts = out.split(LINE_MARKERS);
  const tokens = Lexer.lexInline(parts.map((part, i) => (i % 2 ? "x" : part)).join(""), { gfm: true });
  const isAddress = (token: { type: string; raw: string }) => token.type === "link" && !token.raw.startsWith("[");
  if (tokens.some(isAddress)) return out;
  if (tokens.every((token) => token.type === "text" || token.type === "escape" || token.type === "html")) return out;
  out = parts.map((part, i) => (i % 2 ? part : part.replace(MARKDOWN_SYNTAX, "\\$&"))).join("");
  return out;
}

/**
 * Anchors marked while the tags were stripped, written back as Markdown links.
 * A link with no text, or whose text is only a formula or media, keeps only
 * its contents; an anchor with no address leaves its text alone.
 */
function restoreLinks(text: string): string {
  let out = "";
  const stack: Array<{ href: string | null; start: number }> = [];
  // Walk the markers in order so nested or unclosed anchors cannot pair up wrongly.
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === LINK_OPEN) {
      const mid = text.indexOf(LINK_MID, i);
      if (mid < 0) {
        i += 1;
        continue;
      }
      stack.push({ href: decodeURIComponent(text.slice(i + 1, mid)), start: out.length });
      i = mid + 1;
      continue;
    }
    if (ch === LINK_SKIP) {
      stack.push({ href: null, start: out.length });
      i += 1;
      continue;
    }
    if (ch === LINK_CLOSE) {
      const open = stack.pop();
      if (open?.href && stack.every((outer) => !outer.href)) {
        const inner = out.slice(open.start);
        const label = inner.trim();
        // Media and formulas are not link text; a cloze marker inside a link
        // would be split by the link syntax.
        if (label && !/\u0001|<(img|audio)\b|\$|\{\{c\d+::|\}\}|\n/.test(label)) {
          const lead = inner.slice(0, inner.length - inner.trimStart().length);
          const trail = inner.slice(inner.trimEnd().length);
          out =
            out.slice(0, open.start) +
            `${lead}[${escapeMarkdownLinkText(label)}](${markdownLinkDestination(open.href)})${trail}`;
        }
      }
      i += 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** Pull the `src` filename out of an <img>, <audio> or <source> tag. */
function imgSrc(tag: string): string | null {
  const match = tag.match(/\bsrc\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i);
  if (!match) return null;
  const raw = (match[2] ?? match[3] ?? match[4] ?? "").trim();
  return raw || null;
}

/**
 * Down-convert one Anki field's HTML to DeepHaus card text. Images become
 * canonical `<img src="filename">` markers that {@link rewriteMediaRefs} can
 * later point at hosted URLs.
 */
export function ankiFieldToText(html: string | null | undefined): string {
  if (!html) return "";

  let out = html.replace(/\r\n/g, "\n");

  // A field's own styles and scripts are not card text.
  out = out.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");

  // Mark formulas so they come out as `$…$` / `$$…$$`, the form cards store:
  // MathJax `\(…\)` and `\[…\]`, and the older `[$]`, `[$$]` and `[latex]` tags.
  out = out.replace(/\[\$\$\]([\s\S]*?)\[\/\$\$\]/gi, `${BLOCK_MATH_OPEN}$1${MATH_CLOSE}`);
  out = out.replace(/\[\$\]([\s\S]*?)\[\/\$\]/gi, `${INLINE_MATH_OPEN}$1${MATH_CLOSE}`);
  out = out.replace(/\[latex\]([\s\S]*?)\[\/latex\]/gi, (_m, inner: string) =>
    // A [latex] block is text that usually brings its own `$…$`.
    inner.includes("$") ? inner : `${INLINE_MATH_OPEN}${inner}${MATH_CLOSE}`,
  );
  out = out.replace(/\\\(([\s\S]*?)\\\)/g, `${INLINE_MATH_OPEN}$1${MATH_CLOSE}`);
  out = out.replace(/\\\[([\s\S]*?)\\\]/g, `${BLOCK_MATH_OPEN}$1${MATH_CLOSE}`);

  // Preserve images as a canonical, attribute-free marker.
  out = out.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = imgSrc(tag);
    return src ? `\u0001IMG:${src}\u0001` : "";
  });

  // Preserve audio as a canonical marker: Anki's [sound:file], or an <audio>
  // tag (with the file on the tag itself or on a nested <source>). Video is dropped.
  out = out.replace(/\[sound:([^\]]*)\]/gi, (_m, name: string) => {
    const trimmed = name.trim();
    return trimmed ? `\u0001AUD:${trimmed}\u0001` : "";
  });
  out = out.replace(/<video\b[^>]*>[\s\S]*?<\/video>/gi, "");
  out = out.replace(/<audio\b[^>]*>([\s\S]*?)<\/audio>/gi, (tag: string, inner: string) => {
    const src = imgSrc(tag.slice(0, tag.indexOf(">") + 1)) ?? (inner.match(/<source\b[^>]*>/i) ? imgSrc(inner.match(/<source\b[^>]*>/i)![0]) : null);
    return src ? `\u0001AUD:${src}\u0001` : "";
  });
  out = out.replace(/<audio\b[^>]*>/gi, (tag) => {
    const src = imgSrc(tag);
    return src ? `\u0001AUD:${src}\u0001` : "";
  });
  out = out.replace(/<(video|source)\b[^>]*>/gi, "");
  out = out.replace(/<\/(audio|video)>/gi, "");

  // List items keep their bullet or number.
  const lists: Array<{ ordered: boolean; count: number }> = [];
  out = out.replace(/<\s*(\/?)(ul|ol|li)\b[^>]*>/gi, (raw, closing: string, name: string) => {
    const tag = name.toLowerCase();
    if (tag !== "li") {
      // "1914. War began" is a list that starts at 1914, not at 1.
      const start = Number(/\sstart\s*=\s*["']?(\d{1,9})\b/i.exec(raw)?.[1] ?? 1);
      if (!closing) lists.push({ ordered: tag === "ol", count: start - 1 });
      else lists.pop();
      // A blank line ends the list, so the text after it is not read as its last item.
      return closing ? "\n\n" : "\n";
    }
    if (closing) return ITEM_END;
    const list = lists[lists.length - 1];
    if (list) list.count += 1;
    return `\n${ITEM_START}${list?.ordered ? `${list.count}.` : "-"} `;
  });

  // Block-level tags become line breaks.
  out = out.replace(/<\s*br\s*\/?\s*>/gi, "\n");
  out = out.replace(/<\/(p|div|li|tr|h[1-6]|blockquote)\s*>/gi, "\n");
  out = out.replace(/<\s*(p|div|li|tr|h[1-6]|blockquote)\b[^>]*>/gi, "\n");

  // A link keeps its address when it goes to a web page or an email address;
  // any other anchor (javascript:, Anki's own links, …) keeps only its text.
  out = out.replace(/<a\b([^>]*)>/gi, (_m, attrs: string) => {
    const href = attrs.match(/\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const url = safeLinkHref(decodeEntities((href?.[2] ?? href?.[3] ?? href?.[4] ?? "").trim()));
    return url ? `${LINK_OPEN}${encodeURIComponent(url)}${LINK_MID}` : LINK_SKIP;
  });
  out = out.replace(/<\/a\s*>/gi, LINK_CLOSE);

  // A superscript or subscript stays when it is a plain run of text that opens
  // and closes inside (or outside) any deletion near it.
  out = out.replace(/<(sup|sub)\b[^>]*>((?:(?!<\/?(?:sup|sub)\b)[^\n])*)<\/\1\s*>/gi, (_m, tag: string, inner: string) => {
    const whole = (inner.match(/\{\{c\d+::/g) ?? []).length === (inner.match(/\}\}/g) ?? []).length;
    if (!whole || !inner.replace(/<[a-z/!][^>]*>|&nbsp;/gi, "").trim()) return inner;
    return tag.toLowerCase() === "sup" ? `\u0012${inner}\u0013` : `\u0014${inner}\u0015`;
  });

  // Strip every remaining tag (styling, spans, tables …).
  out = out.replace(/<[a-z/!][^>]*>/gi, "");

  out = decodeEntities(out);

  // A formula is LaTeX, not card markup: set it aside from the escaping below.
  const formulas: string[] = [];
  out = out.replace(MATH_SPAN, (_m, open: string, marked: string) => {
    const formula = marked.replace(SCRIPT_MARKER, "");
    const inline = open === INLINE_MATH_OPEN;
    // An inline formula sits on one line.
    const source = inline ? formula.replace(/\s*\n\s*/g, " ").trim() : formula.trim();
    if (!source) return "";
    formulas.push(inline ? `$${source}$` : `$$${source}$$`);
    return `\u0006${formulas.length - 1}\u0006`;
  });

  // Every tag is gone, so a `<` left now is text Anki had escaped (`&lt;`).
  // Card text may carry raw HTML, so keep it escaped where it could read as a
  // tag (`List&lt;String&gt;` would otherwise render as "List").
  out = out.replace(/&(?=#?[a-z0-9]+;)/gi, "&amp;").replace(/<(?=[a-z/!?])/gi, "&lt;");
  // Likewise a `>` that opens a line (`&gt;90%`) would read as a quotation.
  out = out.replace(/^([ \t]*)>/gm, "$1&gt;");
  out = out.split("\n").map(escapeMarkdownLine).join("\n");

  // A bullet sits on the line of its text; one with no text is dropped.
  // Items follow one another line by line, however the HTML was laid out.
  out = out.replace(/\u0008\s+(?=\u0007)/g, "\u0008\n");
  out = out.replace(ITEM_WITH_TEXT, "$1 ").replace(ITEM_WITHOUT_TEXT, "").replace(/[\u0007\u0008]/g, "");

  out = out.replace(FORMULA_SPAN, (_m, index: string) => formulas[Number(index)] ?? "");

  out = restoreLinks(out).replace(SCRIPT_MARKER, (marker) => SCRIPT_TAGS[marker] ?? "");

  // Restore media markers as canonical tags.
  out = out.replace(/\u0001IMG:([^\u0001]*)\u0001/g, (_m, src: string) => `<img src="${src}">`);
  out = out.replace(/\u0001AUD:([^\u0001]*)\u0001/g, (_m, src: string) => `<audio src="${src}"></audio>`);

  return stripAnkiMediaFilenameArtifacts(out);
}

/** Media filenames referenced by `<img src="...">` or `<audio src="...">` in DeepHaus card text. */
export function extractMediaFilenames(...fields: Array<string | null | undefined>): string[] {
  const names = new Set<string>();
  for (const field of fields) {
    if (!field) continue;
    // The quote that opens the name closes it, so `Crohn's disease.jpg` is one name.
    for (const match of field.matchAll(/<(?:img|audio)\s+src=(?:"([^"]+)"|'([^']+)')[^>]*>/gi)) {
      const name = decodeEntities((match[1] ?? match[2]).trim());
      // Only local (apkg-bundled) filenames — leave hosted URLs untouched.
      if (name && !/^https?:\/\//i.test(name)) names.add(name);
    }
  }
  return [...names];
}

/** Rewrite local `<img>`/`<audio>` filename refs to hosted URLs (images in markdown form). */
export function rewriteMediaRefs(
  text: string | null | undefined,
  filenameToUrl: ReadonlyMap<string, string>,
): string {
  if (!text) return "";
  const rewritten = text.replace(
    /<(img|audio)\s+src=(?:"([^"]+)"|'([^']+)')[^>]*>(?:\s*<\/audio>)?/gi,
    (match, tag: string, doubleQuoted: string | undefined, singleQuoted: string | undefined) => {
      const name = decodeEntities((doubleQuoted ?? singleQuoted ?? "").trim());
      if (/^https?:\/\//i.test(name)) return match;
      const url = filenameToUrl.get(name);
      if (!url) return "";
      return tag.toLowerCase() === "audio" ? `<audio src="${url}"></audio>` : `![image](${url})`;
    },
  );
  return stripMediaFilenameArtifacts(rewritten, mediaFilenameLookup(filenameToUrl));
}
