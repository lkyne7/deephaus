import type { BrowseCardRow } from "@deephaus/api-client";
import { offlineData } from "@/lib/offline-data";

const PAGE_SIZE = 100;

/**
 * The cards a generation job added to a deck, in deck order. Reads the deck
 * newest first and stops once every card is found, or at `limit` for a preview.
 */
export async function loadJobCards(
  deckId: string,
  jobId: string,
  limit = Number.POSITIVE_INFINITY,
): Promise<{ cards: BrowseCardRow[]; ids: string[] }> {
  const ids = await offlineData.listJobCardIds(jobId);
  const wanted = new Set(ids);
  const target = Math.min(ids.length, limit);
  const cards: BrowseCardRow[] = [];

  for (let offset = 0; cards.length < target; offset += PAGE_SIZE) {
    const page = await offlineData.browseCards({ deck_id: deckId, limit: PAGE_SIZE, offset, sort: "newest" });
    cards.push(...page.cards.filter((card) => wanted.has(card.id)));
    if (page.cards.length === 0 || offset + PAGE_SIZE >= page.total) break;
  }

  return {
    cards: cards.slice(0, target).sort((a, b) => a.sort_order - b.sort_order),
    ids,
  };
}
