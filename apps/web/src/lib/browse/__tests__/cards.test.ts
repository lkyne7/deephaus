import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import {
  alphaSortText,
  compareForSort,
  loadBrowseCards,
  loadBrowseSelectAll,
  MAX_SELECT_ALL,
  searchBrowseTags,
  TAG_SEARCH_LIMIT,
} from "../cards";

function rows(count: number, start = 0) {
  return Array.from({ length: count }, (_, i) => ({
    id: `card-${start + i}`,
    type: "basic",
    suspended: (start + i) % 3 === 0,
  }));
}

/** Serves `total` cards through the browse_cards contract, capped at 1000 rows per call. */
function supabaseWith(total: number) {
  const rpc = vi.fn(async (_name: string, args: { p_limit: number; p_offset: number }) => {
    const limit = Math.min(args.p_limit, 1000);
    const count = Math.max(0, Math.min(limit, total - args.p_offset));
    return {
      data: rows(count, args.p_offset).map((row) => ({ ...row, total_count: total })),
      error: null,
    };
  });
  return { client: { rpc } as unknown as SupabaseClient, rpc };
}

describe("loadBrowseCards", () => {
  it("passes paging straight to the RPC without a state filter", async () => {
    const { client, rpc } = supabaseWith(120);
    const result = await loadBrowseCards(client, "user", { limit: 50, offset: 50 });

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_limit: 50, p_offset: 50 });
    expect(result.cards[0].id).toBe("card-50");
    expect(result.total).toBe(120);
  });

  it("leaves a state filter to the RPC in one call, however large the collection", async () => {
    const { client, rpc } = supabaseWith(32_000);
    await loadBrowseCards(client, "user", { state: "suspended", limit: 10, offset: 10 });

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_state: "suspended", p_limit: 10, p_offset: 10 });
  });

  it("doesn't send p_state without a state filter, so older databases still answer", async () => {
    const { client, rpc } = supabaseWith(10);
    await loadBrowseCards(client, "user", { limit: 10 });

    expect(rpc.mock.calls[0][1]).not.toHaveProperty("p_state");
  });

  it("returns nothing when no card is in the requested state", async () => {
    const { client } = supabaseWith(0);
    const result = await loadBrowseCards(client, "user", { state: "suspended" });

    expect(result).toMatchObject({ cards: [], total: 0 });
  });
});

describe("searchBrowseTags", () => {
  function tagsClient(rows: unknown[]) {
    const rpc = vi.fn(async (_name: string, _args: Record<string, unknown>) => ({ data: rows, error: null }));
    return { client: { rpc } as unknown as SupabaseClient, rpc };
  }

  it("searches the server with the trimmed query and returns counts and the total", async () => {
    const { client, rpc } = tagsClient([
      { tag: "Cardiology", cards: 139, total_count: 1166 },
      { tag: "Cardiomyopathy", cards: 4, total_count: 1166 },
    ]);
    const result = await searchBrowseTags(client, "user", { deckId: "deck", query: "  cardio " });

    expect(rpc).toHaveBeenCalledWith("browse_tag_options", {
      p_user_id: "user",
      p_deck_id: "deck",
      p_query: "cardio",
      p_limit: TAG_SEARCH_LIMIT,
    });
    expect(result).toEqual({
      tags: [
        { tag: "Cardiology", cards: 139 },
        { tag: "Cardiomyopathy", cards: 4 },
      ],
      total: 1166,
    });
  });

  it("asks for the most used tags without a query, and never more than the limit", async () => {
    const { client, rpc } = tagsClient([]);
    const result = await searchBrowseTags(client, "user", { query: "   ", limit: 5_000 });

    expect(rpc.mock.calls[0][1]).toMatchObject({ p_deck_id: null, p_query: null, p_limit: TAG_SEARCH_LIMIT });
    expect(result).toEqual({ tags: [], total: 0 });
  });
});

describe("loadBrowseSelectAll", () => {
  function selectAllClient(row: unknown) {
    const single = vi.fn(async () => ({ data: row, error: null }));
    const rpc = vi.fn(() => ({ single }));
    return { client: { rpc } as unknown as SupabaseClient, rpc };
  }

  it("asks for every matching card in one row and passes the filters on", async () => {
    const { client, rpc } = selectAllClient({ ids: ["a", "b"], suspended: 1, total: 2, tags: ["x"] });
    const result = await loadBrowseSelectAll(client, "user", { deckId: "deck", tag: "t", search: " q ", state: "active" });

    expect(rpc).toHaveBeenCalledWith("browse_card_targets", expect.objectContaining({
      p_user_id: "user",
      p_deck_id: "deck",
      p_tag: "t",
      p_search: "q",
      p_state: "active",
      p_limit: MAX_SELECT_ALL,
    }));
    expect(result).toEqual({ ids: ["a", "b"], suspended: 1, total: 2, tags: ["x"], truncated: false });
  });

  it("says when more cards match than one selection holds", async () => {
    const { client } = selectAllClient({ ids: ["a"], suspended: 0, total: 60_000, tags: null });
    const result = await loadBrowseSelectAll(client, "user", {});

    expect(result).toMatchObject({ ids: ["a"], total: 60_000, tags: [], truncated: true });
  });
});

type Row = Record<string, unknown>;

/**
 * A tiny stand-in for the Supabase query builder: `from(table)` returns rows
 * filtered by `eq`/`in`, and `range` pages them. Enough for the scoped path.
 */
function tablesClient(tables: Record<string, Row[]>) {
  const rpc = vi.fn();
  /** Every `order` call, as `table.column asc|desc`. */
  const orders: string[] = [];
  const from = vi.fn((table: string) => {
    let rows = [...(tables[table] ?? [])];
    let withCount = false;
    const builder = {
      select: (_cols: string, opts?: { count?: string }) => {
        withCount = opts?.count === "exact";
        return builder;
      },
      eq: (col: string, value: unknown) => {
        rows = rows.filter((row) => row[col] === value);
        return builder;
      },
      in: (col: string, values: unknown[]) => {
        rows = rows.filter((row) => values.includes(row[col]));
        return builder;
      },
      contains: () => builder,
      or: () => builder,
      order: (col: string, opts?: { ascending?: boolean }) => {
        orders.push(`${table}.${col} ${opts?.ascending === false ? "desc" : "asc"}`);
        return builder;
      },
      range: async (start: number, end: number) => ({
        data: rows.slice(start, end + 1),
        count: withCount ? rows.length : null,
        error: null,
      }),
      then: (resolve: (value: { data: Row[]; error: null }) => unknown) =>
        resolve({ data: rows, error: null }),
    };
    return builder;
  });
  return { client: { rpc, from } as unknown as SupabaseClient, rpc, from, orders };
}

describe("loadBrowseCards scoped to a source or generation runs", () => {
  const tables = {
    generation_jobs: [
      { id: "job-a", source_id: "src-1" },
      { id: "job-b", source_id: "src-2" },
      { id: "job-other", source_id: "src-other-deck" },
      { id: "job-stranger", source_id: "src-stranger" },
    ],
    sources: [
      { id: "src-1", project_id: "deck" },
      { id: "src-2", project_id: "deck" },
      { id: "src-other-deck", project_id: "other" },
      { id: "src-stranger", project_id: "stranger-deck" },
    ],
    projects: [
      { id: "deck", user_id: "user" },
      { id: "other", user_id: "user" },
      { id: "stranger-deck", user_id: "someone-else" },
    ],
    cards: [
      { id: "c1", job_id: "job-a", type: "basic" },
      { id: "c2", job_id: "job-a", type: "basic" },
      { id: "c3", job_id: "job-b", type: "basic" },
      { id: "c4", job_id: "job-other", type: "basic" },
      { id: "c5", job_id: "job-stranger", type: "basic" },
    ],
    card_reviews: [{ card_id: "c2", user_id: "user", suspended: true }],
  };

  it("returns one source's cards with their origin, without the RPC", async () => {
    const { client, rpc } = tablesClient(tables);
    const result = await loadBrowseCards(client, "user", { deckId: "deck", sourceId: "src-1" });

    expect(rpc).not.toHaveBeenCalled();
    expect(result.total).toBe(2);
    expect(result.cards.map((card) => [card.id, card.source_id, card.suspended])).toEqual([
      ["c1", "src-1", false],
      ["c2", "src-1", true],
    ]);
  });

  it("puts the newest cards first when asked, falling back to deck order", async () => {
    const { client, orders } = tablesClient(tables);
    await loadBrowseCards(client, "user", { deckId: "deck", sourceId: "src-1", sort: "newest" });

    expect(orders).toEqual(["cards.created_at desc", "cards.sort_order asc", "cards.id asc"]);
  });

  it("keeps deck order by default", async () => {
    const { client, orders } = tablesClient(tables);
    await loadBrowseCards(client, "user", { deckId: "deck", sourceId: "src-1" });

    expect(orders).toEqual(["cards.sort_order asc", "cards.id asc"]);
  });

  it("keeps runs from other decks out of a job filter", async () => {
    const { client } = tablesClient(tables);
    const result = await loadBrowseCards(client, "user", {
      deckId: "deck",
      jobIds: ["job-b", "job-other"],
    });

    expect(result.cards.map((card) => card.id)).toEqual(["c3"]);
  });

  it("never returns another user's cards for their source or run ids", async () => {
    // A personal access token gets a service-role client, so RLS can't help here.
    const { client } = tablesClient(tables);
    const bySource = await loadBrowseCards(client, "user", { sourceId: "src-stranger" });
    const byRun = await loadBrowseCards(client, "user", { jobIds: ["job-stranger", "job-b"] });

    expect(bySource).toMatchObject({ cards: [], total: 0 });
    expect(byRun.cards.map((card) => card.id)).toEqual(["c3"]);
  });

  it("returns single cards asked for by id, checked through their runs", async () => {
    const { client, rpc } = tablesClient(tables);
    const result = await loadBrowseCards(client, "user", { deckId: "deck", cardIds: ["c2", "c3", "c4", "c5"] });

    expect(rpc).not.toHaveBeenCalled();
    // c4 is in another deck and c5 is someone else's.
    expect(result.cards.map((card) => [card.id, card.source_id])).toEqual([
      ["c2", "src-1"],
      ["c3", "src-2"],
    ]);
  });

  it("returns nothing for card ids that aren't the user's", async () => {
    const { client } = tablesClient(tables);
    const result = await loadBrowseCards(client, "user", { cardIds: ["c5", "missing"] });

    expect(result).toMatchObject({ cards: [], total: 0 });
  });

  it("returns the user's own source without a deck filter", async () => {
    const { client } = tablesClient(tables);
    const result = await loadBrowseCards(client, "user", { sourceId: "src-other-deck" });

    expect(result.cards.map((card) => card.id)).toEqual(["c4"]);
  });

  it("adds each card's last-saved time when asked", async () => {
    const { client, rpc } = tablesClient({
      ...tables,
      cards: tables.cards.map((card) => ({ ...card, updated_at: `${card.id}-time` })),
    });
    rpc.mockResolvedValue({ data: [{ id: "c3", type: "basic", total_count: 1 }], error: null });
    const result = await loadBrowseCards(client, "user", { updatedAt: true });

    expect(result.cards[0].updated_at).toBe("c3-time");
  });

  it("adds origins to an ordinary page when asked", async () => {
    const { client, rpc } = tablesClient({
      ...tables,
      cards: tables.cards.map((card) => ({ ...card, created_at: "2026-11-26T00:00:00Z" })),
    });
    rpc.mockResolvedValue({
      data: [{ id: "c3", type: "basic", total_count: 1 }],
      error: null,
    });
    const result = await loadBrowseCards(client, "user", { deckId: "deck", origin: true });

    expect(result.cards[0]).toMatchObject({ id: "c3", job_id: "job-b", source_id: "src-2" });
  });
});

describe("sorting one source's cards in memory", () => {
  const row = (id: string, sort_order: number, extra: Partial<{ created_at: string; front: string; cloze_text: string }> = {}) => ({
    id,
    tags: [],
    sort_order,
    created_at: extra.created_at ?? null,
    front: extra.front ?? null,
    cloze_text: extra.cloze_text ?? null,
  });
  const order = (sort: Parameters<typeof compareForSort>[0], cards: ReturnType<typeof row>[], reviews = new Map()) =>
    [...cards].sort((a, b) => compareForSort(sort, a, b, reviews)).map((card) => card.id);

  it("reads A-Z from the question, past a leading cloze marker", () => {
    expect(alphaSortText({ cloze_text: "{{c1::Citrate}} forms first" })).toBe("citrate}} forms first");
    expect(order("alpha", [row("b", 0, { front: "Malate" }), row("a", 1, { cloze_text: "{{c2::Acetyl-CoA}} enters" })])).toEqual([
      "a",
      "b",
    ]);
  });

  it("puts due cards first and never-studied ones last, like browse_cards", () => {
    const reviews = new Map([
      ["late", { suspended: false, due: "2026-12-09T00:00:00Z", lapses: 0, difficulty: 4 }],
      ["soon", { suspended: false, due: "2026-12-04T00:00:00Z", lapses: 2, difficulty: 7 }],
    ]);
    const cards = [row("new", 0), row("late", 1), row("soon", 2)];
    expect(order("due", cards, reviews)).toEqual(["soon", "late", "new"]);
    expect(order("lapses", cards, reviews)).toEqual(["soon", "new", "late"]);
    expect(order("difficulty", cards, reviews)).toEqual(["soon", "late", "new"]);
  });

  it("breaks ties by deck order", () => {
    const at = "2026-12-01T00:00:00Z";
    expect(order("newest", [row("second", 1, { created_at: at }), row("first", 0, { created_at: at })])).toEqual([
      "first",
      "second",
    ]);
  });
});
