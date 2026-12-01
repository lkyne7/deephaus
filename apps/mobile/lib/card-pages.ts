/** The most rows one browse request returns, on the server and in the replica. */
export const BROWSE_PAGE_MAX = 200;

type CardPage = { cards: Array<{ id: string }>; total: number };

/**
 * Reads the first `want` rows of a card list, in as many requests as the page
 * limit needs. A list refreshed in place asks for as many rows as it already
 * shows, so coming back from a card deep in a deck doesn't drop the list to
 * its first page.
 */
export async function browseFirstRows<Page extends CardPage>(
  want: number,
  fetchPage: (limit: number, offset: number) => Promise<Page>,
): Promise<Page> {
  const first = await fetchPage(Math.min(want, BROWSE_PAGE_MAX), 0);
  const cards = [...first.cards];
  const seen = new Set(cards.map((card) => card.id));
  let offset = first.cards.length;
  while (offset < want && offset < first.total) {
    const page = await fetchPage(Math.min(want - offset, BROWSE_PAGE_MAX), offset);
    if (page.cards.length === 0) break;
    offset += page.cards.length;
    for (const card of page.cards) {
      // A card added or removed between requests shifts the pages by one.
      if (seen.has(card.id)) continue;
      seen.add(card.id);
      cards.push(card);
    }
  }
  return { ...first, cards };
}
