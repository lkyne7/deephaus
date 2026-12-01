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
 * decoded. Video is dropped.
 */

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

function mediaFilenameTokens(filename: string): string[] {
  const trimmed = filename.trim();
  if (!trimmed) return [];
  const base = trimmed.replace(/\.[^.]+$/i, "");
  return base === trimmed ? [trimmed] : [trimmed, base];
}

const TRAILING_UUID_FILENAME = new RegExp(
  `\\s+[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\\.${IMAGE_EXT_GROUP})?\\s*$`,
  "i",
);

interface FilenameTokens {
  /** Every filename, with and without its extension. */
  exact: Set<string>;
  /** The same, lowercased, for case-insensitive trailing matches. */
  lower: Set<string>;
}

/**
 * A package's filename tokens, built once per filename collection: an import
 * rewrites every field of every card against the same 40k-name map.
 */
const tokenCache = new WeakMap<object, FilenameTokens>();

function filenameTokens(names: Iterable<string> & object): FilenameTokens {
  const cached = tokenCache.get(names);
  if (cached) return cached;
  const exact = new Set<string>();
  const lower = new Set<string>();
  for (const name of names) {
    for (const token of mediaFilenameTokens(name)) {
      exact.add(token);
      lower.add(token.toLowerCase());
    }
  }
  const tokens = { exact, lower };
  tokenCache.set(names, tokens);
  return tokens;
}

/**
 * Strip known filenames from the end of a line, each after whitespace (a name
 * may itself hold spaces). Checks only the line's own word boundaries, so the
 * cost doesn't grow with the number of known files.
 */
function stripTrailingFilenames(line: string, lower: Set<string>): string {
  let current = line;
  for (;;) {
    const end = current.trimEnd();
    let stripped: string | null = null;
    // Each whitespace run is where a trailing filename could begin.
    for (const match of end.matchAll(/\s+/g)) {
      const start = match.index! + match[0].length;
      if (lower.has(end.slice(start).toLowerCase())) {
        stripped = end.slice(0, match.index);
        break;
      }
    }
    if (stripped === null) return current;
    current = stripped;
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
  if (!text) return "";

  const tokens = knownFilenames && knownFilenames.size > 0 ? filenameTokens(knownFilenames) : null;
  const lines = text.split("\n");
  const kept: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      kept.push("");
      continue;
    }

    if (UUID_MEDIA_FILENAME.test(trimmed) || tokens?.exact.has(trimmed)) {
      continue;
    }

    let cleaned = tokens ? stripTrailingFilenames(line, tokens.lower) : line;
    cleaned = cleaned.replace(TRAILING_UUID_FILENAME, "");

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
  out = out.replace(/<\s*(\/?)(ul|ol|li)\b[^>]*>/gi, (_m, closing: string, name: string) => {
    const tag = name.toLowerCase();
    if (tag !== "li") {
      if (!closing) lists.push({ ordered: tag === "ol", count: 0 });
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

  // Strip every remaining tag (styling, spans, anchors, tables …).
  out = out.replace(/<[^>]+>/g, "");

  out = decodeEntities(out);

  // A formula is LaTeX, not card markup: set it aside from the escaping below.
  const formulas: string[] = [];
  out = out.replace(MATH_SPAN, (_m, open: string, formula: string) => {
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

  // A bullet sits on the line of its text; one with no text is dropped.
  // Items follow one another line by line, however the HTML was laid out.
  out = out.replace(/\u0008\s+(?=\u0007)/g, "\u0008\n");
  out = out.replace(ITEM_WITH_TEXT, "$1 ").replace(ITEM_WITHOUT_TEXT, "").replace(/[\u0007\u0008]/g, "");

  out = out.replace(FORMULA_SPAN, (_m, index: string) => formulas[Number(index)] ?? "");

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
/** The map's filenames as a set, made once per map (it is reused for every field). */
const filenameSets = new WeakMap<ReadonlyMap<string, string>, Set<string>>();
function filenameSet(map: ReadonlyMap<string, string>): Set<string> {
  let set = filenameSets.get(map);
  if (!set) {
    set = new Set(map.keys());
    filenameSets.set(map, set);
  }
  return set;
}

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
  return stripAnkiMediaFilenameArtifacts(rewritten, filenameSet(filenameToUrl));
}
