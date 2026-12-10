import type { SupabaseClient } from "@supabase/supabase-js";

/** One query as a test sees it: the table, what was selected and every filter applied. */
export type FakeQuery = {
  table: string;
  select: string;
  head: boolean;
  filters: Array<[method: string, column: string, value: unknown]>;
  orders: string[];
  range: [number, number] | null;
};

type Result = { data?: unknown; error?: { message: string } | null; count?: number | null };

/**
 * A stand-in for the Supabase client that records queries and answers them
 * from `tables` and `rpcs`. Rows are served by `.range()` and capped at 1,000
 * a response, as PostgREST caps them.
 */
export function fakeDb(options: {
  tables?: Record<string, (query: FakeQuery) => Result>;
  rpcs?: Record<string, (args: Record<string, unknown>) => Result>;
}) {
  const queries: FakeQuery[] = [];
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];

  const from = (table: string) => {
    const query: FakeQuery = { table, select: "*", head: false, filters: [], orders: [], range: null };
    queries.push(query);
    const answer = (): Result => {
      const result = options.tables?.[table]?.(query) ?? { data: [] };
      const rows = Array.isArray(result.data) ? result.data : null;
      if (!rows) return { data: result.data ?? null, error: result.error ?? null, count: result.count ?? null };
      const [start, end] = query.range ?? [0, rows.length - 1];
      return {
        data: rows.slice(start, Math.min(end + 1, start + 1000)),
        error: result.error ?? null,
        count: result.count ?? null,
      };
    };
    const builder: Record<string, unknown> = {};
    builder.select = (columns = "*", opts?: { head?: boolean }) => {
      query.select = columns;
      query.head = opts?.head === true;
      return builder;
    };
    for (const method of ["eq", "neq", "gt", "gte", "lt", "lte", "in", "not"]) {
      builder[method] = (column: string, value: unknown) => {
        query.filters.push([method, column, value]);
        return builder;
      };
    }
    builder.order = (column: string) => {
      query.orders.push(column);
      return builder;
    };
    builder.limit = () => builder;
    builder.range = (start: number, end: number) => {
      query.range = [start, end];
      return builder;
    };
    const one = async () => {
      const result = answer();
      return { ...result, data: Array.isArray(result.data) ? (result.data[0] ?? null) : result.data };
    };
    builder.maybeSingle = one;
    builder.single = one;
    builder.then = (resolve: (value: Result) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve(answer()).then(resolve, reject);
    return builder;
  };

  const rpc = async (name: string, args: Record<string, unknown>) => {
    rpcCalls.push({ name, args });
    const result = options.rpcs?.[name]?.(args) ?? {
      data: null,
      error: { message: `function ${name} does not exist` },
    };
    return { data: result.data ?? null, error: result.error ?? null };
  };

  return { supabase: { from, rpc } as unknown as SupabaseClient, queries, rpcCalls };
}

/** `count` consecutive `YYYY-MM-DD` keys ending at `lastKey`, newest first. */
export function consecutiveDays(lastKey: string, count: number): string[] {
  const [year, month, day] = lastKey.split("-").map(Number);
  return Array.from({ length: count }, (_, back) =>
    new Date(Date.UTC(year, month - 1, day - back)).toISOString().slice(0, 10),
  );
}

/** A user_study_settings row. */
export function settingsRow(overrides: Record<string, unknown> = {}) {
  return {
    user_id: "user-1",
    desired_retention: 0.9,
    new_cards_per_day: 10,
    day_start_hour: 4,
    timezone: null,
    easy_days: ["normal", "normal", "normal", "normal", "normal", "normal", "normal"],
    space_out_siblings: true,
    new_card_position: "after",
    new_card_placement: "end",
    review_sort_order: "due",
    max_reviews_per_day: null,
    ...overrides,
  };
}
