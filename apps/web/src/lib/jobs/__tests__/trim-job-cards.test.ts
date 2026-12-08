import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: vi.fn() }));

import { trimJobCardsToLimit } from "@/lib/jobs/processor";

type Row = { id: string; source_chunk_id: string | null };

/** Just enough of the database client for reading a run's cards in pages and deleting some. */
function fakeCards(rows: Row[]) {
  const deleted: string[] = [];
  const supabase = {
    from: () => ({
      select: () => {
        const query = {
          eq: () => query,
          neq: () => query,
          order: () => query,
          range: async (from: number, to: number) => ({ data: rows.slice(from, to + 1), error: null }),
        };
        return query;
      },
      delete: () => ({
        in: async (_column: string, ids: string[]) => {
          deleted.push(...ids);
          return { error: null };
        },
      }),
    }),
  };
  return { supabase: supabase as never, deleted };
}

/** `perSection` cards for each of `sections` sections, in deck order. */
function run(sections: number, perSection: number): Row[] {
  return Array.from({ length: sections * perSection }, (_, index) => ({
    id: `card-${index}`,
    source_chunk_id: `section-${Math.floor(index / perSection)}`,
  }));
}

describe("trimJobCardsToLimit", () => {
  it("leaves a run inside its limit alone", async () => {
    const { supabase, deleted } = fakeCards(run(10, 5));
    await expect(trimJobCardsToLimit(supabase, "job-1", 50)).resolves.toBe(50);
    expect(deleted).toEqual([]);
  });

  it("thins a long run to its limit and keeps cards from every section", async () => {
    // 2,400 cards read over three pages, as a whole book writes.
    const rows = run(400, 6);
    const { supabase, deleted } = fakeCards(rows);
    await expect(trimJobCardsToLimit(supabase, "job-1", 1000)).resolves.toBe(1000);
    expect(deleted).toHaveLength(1400);
    const gone = new Set(deleted);
    const kept = rows.filter((row) => !gone.has(row.id));
    expect(new Set(kept.map((row) => row.source_chunk_id)).size).toBe(400);
    // The first card of each section is the one that stays.
    expect(gone.has("card-0")).toBe(false);
  });
});
