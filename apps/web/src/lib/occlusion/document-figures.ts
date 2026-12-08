/** A picture in a source document, with where it sits and what to call it. */
export type DocumentFigure = {
  imageUrl: string;
  /** The page it is on, for documents that keep their pages (PDFs). */
  page: number | null;
  /** A short title for the card: its caption, else its description, else the section heading. */
  header: string;
  /** The text just before it, to find its place in a document without pages. */
  context: string;
};

type Node = { type?: unknown; attrs?: Record<string, unknown> | null; content?: unknown; text?: unknown };

const MAX_HEADER_CHARS = 140;
const CONTEXT_CHARS = 80;
/** Descriptions the extractor writes when a picture has none of its own. */
const STAND_IN_ALT = /^(extracted figure|figure on page \d+|page \d+ image|image|img[-_ ]?\d+(\.\w+)?)$/i;

function nodeText(node: Node): string {
  if (typeof node.text === "string") return node.text;
  // Inline maths, as a card writes it.
  if (node.type === "latexInline" && typeof node.attrs?.formula === "string") {
    return "$" + node.attrs.formula + "$";
  }
  if (!Array.isArray(node.content)) return "";
  return (node.content as Node[]).map(nodeText).join("");
}

function squash(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** A caption cut to its first sentence, so a long legend doesn't crowd the card. */
function shortHeader(text: string): string {
  const clean = squash(text);
  if (clean.length <= MAX_HEADER_CHARS) return clean;
  const sentence = clean.slice(0, MAX_HEADER_CHARS).match(/^.{20,}?[.!?](?=\s|$)/)?.[0];
  return sentence ?? `${clean.slice(0, MAX_HEADER_CHARS - 1).trimEnd()}…`;
}

/** Text as it is compared when placing a picture by the words before it. */
export function figureContextKey(text: string): string {
  return squash(text).toLowerCase();
}

/**
 * Every picture in a source document, in reading order, once each. A caption
 * directly after a picture titles it; otherwise its own description does, and
 * failing that the heading it sits under.
 */
export function sourceDocumentFigures(content: unknown): DocumentFigure[] {
  const figures: DocumentFigure[] = [];
  const seen = new Set<string>();
  let page: number | null = null;
  let heading = "";
  let lastText = "";
  /** The picture just passed, while it can still take a caption. */
  let awaitingCaption: (DocumentFigure & { captioned: boolean }) | null = null;

  const walk = (value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const node = value as Node;
    const attrs = node.attrs ?? {};

    if (node.type === "image") {
      const src = typeof attrs.src === "string" ? attrs.src : "";
      if (!src || seen.has(src)) return;
      seen.add(src);
      const alt = squash(typeof attrs.alt === "string" ? attrs.alt : "");
      const figure = {
        imageUrl: src,
        page,
        header: shortHeader(alt && !STAND_IN_ALT.test(alt) ? alt : heading),
        context: figureContextKey(lastText).slice(-CONTEXT_CHARS),
        captioned: false,
      };
      figures.push(figure);
      awaitingCaption = figure;
      return;
    }

    if (node.type === "heading") {
      const text = squash(nodeText(node));
      if (typeof attrs.sourcePage === "number") page = attrs.sourcePage;
      else if (text) heading = text;
      awaitingCaption = null;
      return;
    }

    if (node.type === "paragraph") {
      // A paragraph can hold a picture inline (pasted or Word documents).
      const children = Array.isArray(node.content) ? (node.content as Node[]) : [];
      if (children.some((child) => child?.type === "image")) {
        children.forEach(walk);
        return;
      }
      const text = squash(nodeText(node));
      if (!text) return;
      const isCaption = attrs.class === "source-figure-caption" || /^(fig(ure)?\.?|diagram|plate)\s*\d/i.test(text);
      if (awaitingCaption && !awaitingCaption.captioned && isCaption) {
        awaitingCaption.header = shortHeader(text);
        awaitingCaption.captioned = true;
        return;
      }
      awaitingCaption = null;
      lastText = text;
      return;
    }

    if (Array.isArray(node.content)) (node.content as unknown[]).forEach(walk);
  };

  walk(content);
  return figures.map(({ imageUrl, page: figurePage, header, context }) => ({
    imageUrl,
    page: figurePage,
    header,
    context,
  }));
}

/**
 * Which of a run's sections each picture belongs to, by position in the run.
 * A document with pages places a picture by its page, and leaves out pictures
 * on pages the run doesn't cover. Without pages, the words before the picture
 * find its section; a picture that can't be placed goes last when the run
 * covers the whole source, and is left out when it covers only part.
 */
export function placeFigures(
  figures: DocumentFigure[],
  sections: Array<{ pages: { start: number; end: number } | null; text: string }>,
  partial: boolean,
): Array<{ figure: DocumentFigure; position: number }> {
  const pagePosition = new Map<number, number>();
  sections.forEach((section, position) => {
    if (!section.pages) return;
    for (let number = section.pages.start; number <= section.pages.end; number += 1) {
      if (!pagePosition.has(number)) pagePosition.set(number, position);
    }
  });
  let keys: string[] | null = null;
  const placed: Array<{ figure: DocumentFigure; position: number }> = [];
  for (const figure of figures) {
    let position: number | null = null;
    if (figure.page !== null && pagePosition.size > 0) {
      position = pagePosition.get(figure.page) ?? null;
    } else {
      if (figure.context.length >= 24) {
        keys ??= sections.map((section) => figureContextKey(section.text));
        const found = keys.findIndex((key) => key.includes(figure.context));
        if (found >= 0) position = found;
      }
      if (position === null && !partial && sections.length > 0) position = sections.length - 1;
    }
    if (position !== null) placed.push({ figure, position });
  }
  return placed;
}

/**
 * At most `max` items, evenly spaced through the list. A cap that kept the
 * first ones gave a whole book diagram cards for its opening chapters only.
 */
export function spreadEvenly<T>(items: T[], max: number): T[] {
  if (max <= 0) return [];
  if (items.length <= max) return items;
  if (max === 1) return [items[0]!];
  const picked = new Set<number>();
  for (let index = 0; index < max; index += 1) {
    picked.add(Math.round((index * (items.length - 1)) / (max - 1)));
  }
  return items.filter((_, index) => picked.has(index));
}

/** Says so when a source has more labelled diagrams than one run makes cards from. */
export function diagramsLeftNote(made: number, found: number): string | null {
  if (made <= 0 || found <= made) return null;
  return `Image Occlusion cards were made from ${made} of ${found} labelled diagrams, spread through the source. Open a diagram in the source to make cards from another.`;
}
