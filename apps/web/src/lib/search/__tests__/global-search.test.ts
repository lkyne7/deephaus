import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/browse/cards", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/browse/cards")>()),
  loadBrowseCards: vi.fn(async () => ({ cards: [], total: 0, limit: 5, offset: 0 })),
}));
vi.mock("@/lib/community/load-community-decks", () => ({ loadCommunityDecks: vi.fn(async () => []) }));
vi.mock("@/lib/study/deck-summaries", () => ({ fetchStudyDeckSummaries: vi.fn(async () => []) }));

import { loadBrowseCards } from "@/lib/browse/cards";
import { deckSearchPattern, runGlobalSearch } from "../global-search";

/** Records the deck query and answers it with `rows` and an exact `count`. */
function projectsClient(rows: Array<{ id: string; name: string; deck_name: string | null }>, count: number) {
  const calls: { or?: string; limit?: number; count?: string } = {};
  const builder = {
    select: (_cols: string, opts?: { count?: string }) => {
      calls.count = opts?.count;
      return builder;
    },
    eq: () => builder,
    or: (filter: string) => {
      calls.or = filter;
      return builder;
    },
    order: () => builder,
    limit: async (n: number) => {
      calls.limit = n;
      return { data: rows.slice(0, n), count, error: null };
    },
  };
  const from = vi.fn(() => builder);
  return { client: { from } as unknown as SupabaseClient, calls, from };
}

describe("deckSearchPattern", () => {
  it("keeps PostgREST filter syntax out of the pattern", () => {
    expect(deckSearchPattern("cells, (part 2)")).toBe("%cells   part 2%");
    expect(deckSearchPattern("100% \\ *")).toBe("%100%");
  });

  it("matches an underscore literally", () => {
    expect(deckSearchPattern("snake_case")).toBe("%snake\\_case%");
  });

  it("is null when nothing searchable is left", () => {
    expect(deckSearchPattern(" ,() ")).toBeNull();
  });
});

describe("runGlobalSearch", () => {
  it("searches decks for a query with commas and brackets", async () => {
    const { client, calls } = projectsClient([{ id: "d1", name: "Cells", deck_name: null }], 1);
    const result = await runGlobalSearch(client, "user", "cells, (part 2)", 4);

    expect(calls.or).toBe("deck_name.ilike.%cells   part 2%,name.ilike.%cells   part 2%");
    expect(result.results.find((hit) => hit.kind === "deck")?.id).toBe("d1");
  });

  it("reports the exact deck count, not just the rows shown", async () => {
    const rows = Array.from({ length: 4 }, (_, i) => ({ id: `d${i}`, name: `Deck ${i}`, deck_name: null }));
    const { client, calls } = projectsClient(rows, 12);
    const result = await runGlobalSearch(client, "user", "deck", 4);

    expect(calls.count).toBe("exact");
    expect(result.totals.deck).toBe(12);
    expect(result.results.filter((hit) => hit.kind === "deck")).toHaveLength(4);
  });

  it("skips the deck query when only filter syntax was typed", async () => {
    const { client, from } = projectsClient([], 0);
    const result = await runGlobalSearch(client, "user", "(,)", 4);

    expect(from).not.toHaveBeenCalled();
    expect(result.totals.deck).toBe(0);
  });

  it("links a card hit to that card, not just to a list it may not lead", async () => {
    vi.mocked(loadBrowseCards).mockResolvedValueOnce({
      cards: [{ id: "c2", deck_id: "d1", deck_name: "Deck", type: "basic", front: "Two cells", back: "x" }],
      total: 1,
      limit: 5,
      offset: 0,
    } as unknown as Awaited<ReturnType<typeof loadBrowseCards>>);
    const { results } = await runGlobalSearch(projectsClient([], 0).client, "user", "cells", 4);

    expect(results.find((hit) => hit.kind === "card")?.href).toBe("/cards?deck=d1&q=cells&card=c2");
  });
});
