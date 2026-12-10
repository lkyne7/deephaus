import type { SupabaseClient } from "@supabase/supabase-js";
import { cardPreviewText, filterSafeSearch, loadBrowseCards } from "@/lib/browse/cards";
import { loadCommunityDecks } from "@/lib/community/load-community-decks";
import { fetchStudyDeckSummaries } from "@/lib/study/deck-summaries";
import { deckHref } from "@/lib/decks/deck-link";

export type GlobalSearchKind = "deck" | "card" | "community";

export type GlobalSearchHit = {
  kind: GlobalSearchKind;
  id: string;
  title: string;
  subtitle: string | null;
  href: string;
  cardType?: "basic" | "cloze" | "image-occlusion";
  dueCount?: number;
};

export type GlobalSearchTotals = Record<GlobalSearchKind, number>;

export type GlobalSearchResponse = {
  query: string;
  results: GlobalSearchHit[];
  totals: GlobalSearchTotals;
};

const DEFAULT_PER_KIND = 4;

/**
 * An ilike pattern safe inside a PostgREST `or=(…)` filter: commas, brackets,
 * `%`, `*` and backslashes become spaces (as on the Cards page), so a query
 * like "a, b (c)" can't break the filter. Null when nothing searchable is left.
 */
export function deckSearchPattern(query: string): string | null {
  const term = filterSafeSearch(query);
  // `_` is ilike's one-character wildcard; match it literally.
  return term ? `%${term.replace(/_/g, "\\_")}%` : null;
}

function matchesNeedle(text: string | null | undefined, needle: string): boolean {
  return (text ?? "").toLowerCase().includes(needle);
}

export async function runGlobalSearch(
  supabase: SupabaseClient,
  userId: string,
  query: string,
  perKind = DEFAULT_PER_KIND,
): Promise<GlobalSearchResponse> {
  const trimmed = query.trim();
  const emptyTotals: GlobalSearchTotals = { deck: 0, card: 0, community: 0 };
  if (!trimmed) {
    return { query: trimmed, results: [], totals: emptyTotals };
  }

  const needle = trimmed.toLowerCase();
  const pattern = deckSearchPattern(trimmed);

  const [projectsRes, cardsRes, communityAll] = await Promise.all([
    pattern
      ? supabase
          .from("projects")
          .select("id, name, deck_name", { count: "exact" })
          .eq("user_id", userId)
          .or(`deck_name.ilike.${pattern},name.ilike.${pattern}`)
          .order("updated_at", { ascending: false })
          .limit(perKind)
      : Promise.resolve({ data: [], count: 0, error: null }),
    loadBrowseCards(supabase, userId, { search: trimmed, limit: perKind + 1, offset: 0 }),
    loadCommunityDecks(supabase, userId),
  ]);

  if (projectsRes.error) throw new Error(projectsRes.error.message);

  const deckRows = (projectsRes.data ?? []) as Array<{ id: string; name: string | null; deck_name: string | null }>;
  // Due counts for the decks that matched, not every deck on every search.
  // They are a nicety; search shouldn't fail without them.
  const deckSummaries = deckRows.length
    ? await fetchStudyDeckSummaries(
        supabase,
        userId,
        undefined,
        deckRows.map((project) => project.id),
      ).catch(() => null)
    : null;
  // The exact count, not the rows fetched (which stop at perKind).
  const deckTotal = projectsRes.count ?? deckRows.length;
  const deckHits: GlobalSearchHit[] = deckRows.slice(0, perKind).map((project) => {
    const title = project.deck_name || project.name || "Untitled deck";
    return {
      kind: "deck",
      id: project.id,
      title,
      subtitle: "Deck",
      href: deckHref(project.id),
      dueCount: deckSummaries?.find((row) => row.project_id === project.id)?.due_count,
    };
  });

  const cardTotal = cardsRes.total;
  const cardHits: GlobalSearchHit[] = cardsRes.cards.slice(0, perKind).map((card) => ({
    kind: "card",
    id: card.id,
    title: cardPreviewText(card) || "Empty card",
    subtitle: card.deck_name,
    href: `/cards?deck=${encodeURIComponent(card.deck_id)}&q=${encodeURIComponent(trimmed)}&card=${encodeURIComponent(card.id)}`,
    cardType: card.type,
  }));

  const communityRows = communityAll.filter(
    (deck) =>
      matchesNeedle(deck.title, needle) || matchesNeedle(deck.description, needle),
  );
  const communityTotal = communityRows.length;
  const communityHits: GlobalSearchHit[] = communityRows.slice(0, perKind).map((deck) => ({
    kind: "community",
    id: deck.id,
    title: deck.title,
    subtitle: deck.description?.trim() || `${deck.card_count} cards · Community`,
    href: `/community?deck=${encodeURIComponent(deck.id)}`,
  }));

  const results = [...cardHits, ...deckHits, ...communityHits];

  return {
    query: trimmed,
    results,
    totals: {
      deck: deckTotal,
      card: cardTotal,
      community: communityTotal,
    },
  };
}
