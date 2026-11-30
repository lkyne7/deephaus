import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { loadBrowseCards } from "../cards";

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

  it("returns exact totals and pages for suspended cards", async () => {
    const { client } = supabaseWith(90);
    const result = await loadBrowseCards(client, "user", {
      state: "suspended",
      limit: 10,
      offset: 10,
    });

    expect(result.total).toBe(30);
    expect(result.cards).toHaveLength(10);
    expect(result.cards[0].id).toBe("card-30");
    expect(result.cards.every((card) => card.suspended)).toBe(true);
  });

  it("walks every chunk for active cards", async () => {
    const { client, rpc } = supabaseWith(2500);
    const result = await loadBrowseCards(client, "user", { state: "active", limit: 50 });

    expect(rpc).toHaveBeenCalledTimes(3);
    expect(result.total).toBe(1666);
    expect(result.cards.every((card) => !card.suspended)).toBe(true);
  });

  it("returns nothing when no card is in the requested state", async () => {
    const { client } = supabaseWith(0);
    const result = await loadBrowseCards(client, "user", { state: "suspended" });

    expect(result).toMatchObject({ cards: [], total: 0 });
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
