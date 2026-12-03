import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadSuspendedCardIds } from "@/lib/exams/options";

// A stand-in for the API, which returns at most `cap` rows per request.
function fakeSupabase(rows: { id: number; card_id: string }[], cap = 1_000) {
  const ranges: [number, number][] = [];
  const client = {
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        order: () => query,
        range: async (from: number, to: number) => {
          ranges.push([from, to]);
          return { data: rows.slice(from, Math.min(to + 1, from + cap)), error: null };
        },
      };
      return query;
    },
  };
  return { client: client as unknown as SupabaseClient, ranges };
}

describe("loadSuspendedCardIds", () => {
  it("reads past the API's 1,000-row cap", async () => {
    const rows = Array.from({ length: 2_500 }, (_, i) => ({ id: i, card_id: `card-${i}` }));
    const { client, ranges } = fakeSupabase(rows);
    const ids = await loadSuspendedCardIds(client, "user");
    expect(ids).toHaveLength(2_500);
    expect(ids.at(-1)).toBe("card-2499");
    expect(ranges).toEqual([
      [0, 999],
      [1_000, 1_999],
      [2_000, 2_999],
    ]);
  });

  it("stops after one request when there are few", async () => {
    const { client, ranges } = fakeSupabase([{ id: 1, card_id: "a" }]);
    expect(await loadSuspendedCardIds(client, "user")).toEqual(["a"]);
    expect(ranges).toHaveLength(1);
  });
});
