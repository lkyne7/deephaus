import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, it } from "vitest";
import { fetchDueStudyRows } from "@/lib/study/queue";

const DECK = "deck-1";

function row(n: number) {
  return {
    card_id: `card-${String(n).padStart(5, "0")}`,
    cloze_ord: 0,
    due: "2026-11-30T00:00:00Z",
    state: 2,
    cards: {
      id: `card-${n}`,
      type: "basic",
      generation_jobs: { sources: { project_id: DECK } },
    },
  };
}

/** A query builder that serves `rows` by `.range()`, capped at 1,000 like PostgREST. */
function fakeSupabase(rows: unknown[]) {
  const calls = { ranges: [] as Array<[number, number]>, orders: [] as string[] };
  const builder: Record<string, unknown> = {};
  let range: [number, number] | null = null;
  for (const method of ["select", "eq", "lte", "gt", "lt", "neq", "in"]) {
    builder[method] = () => builder;
  }
  builder.order = (column: string) => {
    calls.orders.push(column);
    return builder;
  };
  builder.range = (from: number, to: number) => {
    range = [from, to];
    calls.ranges.push(range);
    return builder;
  };
  builder.then = (resolve: (value: unknown) => void) => {
    const [from, to] = range ?? [0, rows.length - 1];
    resolve({ data: rows.slice(from, Math.min(to + 1, from + 1000)), error: null });
  };
  const supabase = { from: () => builder } as unknown as SupabaseClient;
  return { supabase, calls };
}

it("pages past PostgREST's 1,000-row cap with a stable order", async () => {
  const rows = Array.from({ length: 2345 }, (_, n) => row(n));
  const { supabase, calls } = fakeSupabase(rows);

  const due = await fetchDueStudyRows(supabase, DECK, "user-1", "2026-11-30T12:00:00Z");

  expect(due).toHaveLength(2345);
  expect(calls.ranges).toEqual([
    [0, 999],
    [1000, 1999],
    [2000, 2999],
  ]);
  expect(calls.orders.slice(0, 2)).toEqual(["card_id", "cloze_ord"]);
});
