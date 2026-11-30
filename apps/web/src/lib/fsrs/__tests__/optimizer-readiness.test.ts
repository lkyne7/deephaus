import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, it } from "vitest";
import { fetchTrainingLogs } from "@/lib/fsrs/optimizer-readiness";

function fakeSupabase(total: number) {
  const ranges: Array<[number, number]> = [];
  const builder: Record<string, unknown> = {};
  let range: [number, number] = [0, 0];
  builder.select = () => builder;
  builder.eq = () => builder;
  builder.order = () => builder;
  builder.range = (from: number, to: number) => {
    range = [from, to];
    ranges.push(range);
    return builder;
  };
  builder.then = (resolve: (value: unknown) => void) => {
    const [from, to] = range;
    const end = Math.min(to + 1, from + 1000, total);
    const data = Array.from({ length: Math.max(0, end - from) }, (_, i) => ({
      card_id: "c",
      cloze_ord: 0,
      rating: 3,
      state: 2,
      review: new Date(Date.UTC(2026, 0, 1) + (from + i) * 60_000).toISOString(),
    }));
    resolve({ data, error: null });
  };
  return { supabase: { from: () => builder } as unknown as SupabaseClient, ranges };
}

it("reads every log a page at a time, not just the first 1,000", async () => {
  const { supabase, ranges } = fakeSupabase(2500);
  const { rows, error } = await fetchTrainingLogs(supabase, "user-1", "card_id");
  expect(error).toBeNull();
  expect(rows).toHaveLength(2500);
  expect(ranges).toHaveLength(3);
});

it("stops at the cap", async () => {
  const { supabase, ranges } = fakeSupabase(10_000);
  const { rows } = await fetchTrainingLogs(supabase, "user-1", "card_id", 2500);
  expect(rows).toHaveLength(2500);
  expect(ranges.at(-1)).toEqual([2000, 2499]);
});
