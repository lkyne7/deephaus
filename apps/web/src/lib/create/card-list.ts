/**
 * Pure rules for the Create page's card list and its open-card editor, kept
 * out of the page component so they can be tested on their own.
 */

/**
 * The list after its first page has been fetched again (cards arriving during
 * a run): the fresh page, then the cards that were already loaded below it.
 *
 * Later pages are fetched by offset, which only works while the loaded cards
 * are an unbroken run from the top of the list. When more than a page of cards
 * arrived since the last refresh, the fresh page shares no card with what was
 * loaded and the cards in between were never fetched; keeping the old ones
 * would leave that gap in the list for good. So without an overlap the list
 * restarts from the fresh page and paging fills in the rest.
 */
export function mergeRefreshedPage<T extends { id: string }>(loaded: T[], page: T[]): T[] {
  // Nothing came back (every card on the page is waiting out a delete's undo
  // window, say): there is no fresh page to start over from.
  if (page.length === 0) return loaded;
  const loadedIds = new Set(loaded.map((card) => card.id));
  if (!page.some((card) => loadedIds.has(card.id))) return page;
  const pageIds = new Set(page.map((card) => card.id));
  return [...page, ...loaded.filter((card) => !pageIds.has(card.id))];
}

/**
 * Card revisions with these cards moved on by one. A card's revision counts
 * the times something other than its open editor rewrote it (the assistant, a
 * one-click rewrite, an undo of either).
 */
export function withBumpedRevisions(
  revisions: ReadonlyMap<string, number>,
  cardIds: Iterable<string>,
): Map<string, number> {
  const next = new Map(revisions);
  for (const id of cardIds) next.set(id, (next.get(id) ?? 0) + 1);
  return next;
}

/**
 * React key for the open card's editor. The editor copies the card into its
 * own draft when it mounts and saves every field from that draft, so after an
 * outside rewrite it must start again from the new text: left mounted, it
 * would show the old text and its next save would put the old text back.
 */
export function cardEditorKey(cardId: string, revisions: ReadonlyMap<string, number>): string {
  return `${cardId}:${revisions.get(cardId) ?? 0}`;
}
