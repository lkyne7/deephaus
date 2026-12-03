/**
 * Finding a card's evidence quote on a page of the original file.
 *
 * The quote was copied from the text extracted from the file, while the page
 * shows the file's own text: spacing, line breaks, hyphens, ligatures and
 * markdown marks differ between the two. So both sides are squashed to their
 * letters and digits before they are compared, and each squashed character
 * remembers where it came from so a match can be drawn back on the page.
 */

export type Squashed = {
  /** Lower-case letters and digits only. */
  text: string;
  /** For each character of `text`, the index in the original it came from. */
  at: number[];
};

const KEEP = /[\p{L}\p{N}]/u;

export function squash(original: string): Squashed {
  let text = "";
  const at: number[] = [];
  let index = 0;
  for (const char of original) {
    // NFKD opens ligatures ("ﬁ" to "fi") and drops accents to separate marks, which KEEP then skips.
    for (const part of char.normalize("NFKD").toLowerCase()) {
      if (!KEEP.test(part)) continue;
      text += part;
      at.push(index);
    }
    index += char.length;
  }
  return { text, at };
}

const ANCHOR = 40;
const SHORTEST = 12;

/**
 * Where `quote` sits in `page`, both already squashed, as a half-open range.
 * A quote that isn't there word for word is still found by its opening and
 * closing stretches when they sit a plausible distance apart, which covers a
 * dropped footnote mark or a figure label in the middle of it.
 */
export function locateQuote(page: string, quote: string): { start: number; end: number } | null {
  if (quote.length < SHORTEST || page.length < quote.length / 2) return null;
  const exact = page.indexOf(quote);
  if (exact >= 0) return { start: exact, end: exact + quote.length };
  if (quote.length < ANCHOR * 2) return null;

  const head = quote.slice(0, ANCHOR);
  const tail = quote.slice(-ANCHOR);
  const longest = Math.round(quote.length * 1.5) + ANCHOR;
  let from = page.indexOf(head);
  while (from >= 0) {
    const to = page.indexOf(tail, from + ANCHOR);
    if (to >= 0 && to + ANCHOR - from <= longest) return { start: from, end: to + ANCHOR };
    from = page.indexOf(head, from + 1);
  }
  return null;
}

/** The pages a card's reference names ("PDF::Page3", "Slides::Page3-5"), or null when it names none. */
export function refPages(ref: string | null | undefined, pages: number): { from: number; to: number } | null {
  const match = ref?.match(/::Page(\d+)(?:-(\d+))?$/);
  if (!match) return null;
  const first = Number(match[1]);
  const last = match[2] ? Number(match[2]) : first;
  const from = Math.max(1, Math.min(first, last));
  const to = Math.min(pages, Math.max(first, last));
  return from <= to ? { from, to } : null;
}

export type FractionBox = { x: number; y: number; width: number; height: number };

/**
 * Boxes of text pieces joined into one box per line, so a highlighted passage
 * is a few strips and not one box per word. Pieces count as one line when
 * their middles are level and they touch or nearly touch.
 */
export function mergeLineBoxes(boxes: readonly FractionBox[], gap = 0.02): FractionBox[] {
  const lines: FractionBox[] = [];
  for (const box of boxes) {
    if (box.width <= 0 || box.height <= 0) continue;
    const last = lines[lines.length - 1];
    const level =
      last !== undefined && Math.abs(last.y + last.height / 2 - (box.y + box.height / 2)) < Math.max(last.height, box.height) / 2;
    if (last && level && box.x <= last.x + last.width + gap && box.x + box.width >= last.x - gap) {
      const left = Math.min(last.x, box.x);
      const top = Math.min(last.y, box.y);
      const right = Math.max(last.x + last.width, box.x + box.width);
      const bottom = Math.max(last.y + last.height, box.y + box.height);
      lines[lines.length - 1] = { x: left, y: top, width: right - left, height: bottom - top };
    } else {
      lines.push({ ...box });
    }
  }
  return lines;
}

/**
 * Which page each card sits on, given a way to read a page's text. A card is
 * looked for on the pages its reference names, or on every page when it names
 * none (a Word file has no page numbers of its own). Cards that can't be found
 * are put on the first page of a short reference and left out of a long one,
 * where the guess would be wrong more often than right.
 */
export async function placeCards(
  cards: readonly { cardId: string; quote: string; ref: string | null }[],
  pages: number,
  pageText: (page: number) => Promise<string>,
  options: { maxPagesWithoutRef?: number; cancelled?: () => boolean } = {},
): Promise<Map<string, { page: number; found: boolean }>> {
  const placed = new Map<string, { page: number; found: boolean }>();
  const everyPage = Math.min(pages, options.maxPagesWithoutRef ?? 300);
  for (const card of cards) {
    if (options.cancelled?.()) break;
    const quote = squash(card.quote).text;
    const named = refPages(card.ref, pages);
    const range = named ?? { from: 1, to: everyPage };
    let found: number | null = null;
    if (quote.length >= SHORTEST) {
      for (let page = range.from; page <= range.to; page += 1) {
        if (options.cancelled?.()) return placed;
        if (locateQuote(await pageText(page), quote)) {
          found = page;
          break;
        }
      }
    }
    if (found !== null) placed.set(card.cardId, { page: found, found: true });
    else if (named && named.to - named.from <= 1) placed.set(card.cardId, { page: named.from, found: false });
  }
  return placed;
}
