import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, it } from "vitest";
import {
  fetchDueStudyRows,
  fetchLearnAheadStudyRows,
  fetchStudiedToday,
  fetchUpcomingStudyRows,
  mapDueRowToQueueItem,
} from "@/lib/study/queue";

const DECK = "deck-1";

function row(n: number) {
  return {
    card_id: `card-${String(n).padStart(5, "0")}`,
    cloze_ord: 0,
    due: "2026-11-30T00:00:00Z",
    state: 2,
    type: "basic",
    sort_order: n,
  };
}

/** A query builder that serves `rows` by `.range()`, capped at 1,000 like PostgREST. */
function fakeSupabase(rows: unknown[]) {
  const calls = { ranges: [] as Array<[number, number]>, orders: [] as string[] };
  const builder: Record<string, unknown> = {};
  let range: [number, number] | null = null;
  for (const method of ["select", "eq", "lte", "gte", "gt", "lt", "neq", "in"]) {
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
  const rpcs: Array<{ name: string; args: Record<string, unknown> }> = [];
  const supabase = {
    from: () => builder,
    // A function answers with everything at once: PostgREST's row cap is for tables.
    rpc: (name: string, args: Record<string, unknown>) => {
      rpcs.push({ name, args });
      return Promise.resolve({ data: rows, error: null });
    },
  } as unknown as SupabaseClient;
  return { supabase, calls, rpcs };
}

it("gets every due card of a large deck in one call, past the 1,000-row cap", async () => {
  const rows = Array.from({ length: 2345 }, (_, n) => row(n));
  const { supabase, calls, rpcs } = fakeSupabase(rows);

  const due = await fetchDueStudyRows(supabase, DECK, "user-1", "2026-11-30T12:00:00Z");

  expect(due).toHaveLength(2345);
  expect(rpcs).toEqual([
    {
      name: "get_deck_due_reviews",
      args: { p_deck_id: DECK, p_user_id: "user-1", p_due_through: "2026-11-30T12:00:00Z" },
    },
  ]);
  // No table reads, so nothing to page.
  expect(calls.ranges).toEqual([]);

  // A due row becomes a queue item for its card, without content.
  const item = mapDueRowToQueueItem(due[7]);
  expect(item.card).toMatchObject({ id: "card-00007", type: "basic", sort_order: 7, front: null });
  expect(item.review).toMatchObject({ card_id: "card-00007", cloze_ord: 0, state: 2 });
});

it("asks for learning cards and for upcoming reviews by window and state", async () => {
  const rows = [
    { ...row(2), due: "2026-12-01T09:00:00Z" },
    { ...row(1), due: "2026-12-01T08:00:00Z" },
    { ...row(3), due: "2026-12-01T08:00:00Z" },
  ];
  const { supabase, rpcs } = fakeSupabase(rows);

  await fetchLearnAheadStudyRows(supabase, DECK, "user-1", "2026-11-30T12:00:00.000Z", 20);
  const upcoming = await fetchUpcomingStudyRows(
    supabase,
    DECK,
    "user-1",
    "2026-11-30T12:00:00.000Z",
    "2026-12-02T04:00:00.000Z",
  );

  expect(rpcs.map((call) => call.args)).toEqual([
    {
      p_deck_id: DECK,
      p_user_id: "user-1",
      p_due_after: "2026-11-30T12:00:00.000Z",
      p_due_through: "2026-11-30T12:20:00.000Z",
      p_states: [1, 3],
    },
    {
      p_deck_id: DECK,
      p_user_id: "user-1",
      p_due_after: "2026-11-30T12:00:00.000Z",
      p_due_before: "2026-12-02T04:00:00.000Z",
      p_states: [2],
    },
  ]);
  // Soonest first, and cards due at the same moment keep the order they came in.
  expect(upcoming.map((item) => item.card_id)).toEqual(["card-00001", "card-00003", "card-00002"]);
});

it("counts every grade of a long study day, past the 1,000-row cap", async () => {
  // 1,200 reviews (state 2) then 300 first looks at new cards.
  const logs = Array.from({ length: 1500 }, (_, n) => ({
    card_id: `card-${n}`,
    cloze_ord: n % 2,
    state: n < 1200 ? 2 : 0,
  }));
  const { supabase, calls } = fakeSupabase(logs);

  const studied = await fetchStudiedToday(supabase, DECK, "user-1", "2026-11-30T09:00:00Z");

  expect(studied.reviewsDone).toBe(1200);
  expect(studied.units).toHaveLength(1500);
  expect(studied.units[1499]).toEqual({ card_id: "card-1499", cloze_ord: 1 });
  expect(calls.ranges).toEqual([
    [0, 999],
    [1000, 1999],
  ]);
  expect(calls.orders).toEqual(["review", "id", "review", "id"]);
});
