import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const CARD_IDS = ["card-1", "card-2", "card-3"];

vi.mock("@/lib/fsrs/card-counts", () => ({
  countDeckCards: vi.fn(async () => 3),
  countTotalUserCards: vi.fn(async () => 3),
  fetchCardCountsByDeck: vi.fn(async () => new Map([["deck-1", 3]])),
  fetchReviewsForCardIds: vi.fn(async () => new Map()),
  loadDeckCardIndex: vi.fn(async () => ({
    deckByCard: new Map(["card-1", "card-2", "card-3"].map((id) => [id, "deck-1"])),
    cardsByDeck: new Map([["deck-1", ["card-1", "card-2", "card-3"]]]),
  })),
}));

import { getAdvancedStats } from "@/lib/fsrs/advanced-stats";
import { consecutiveDays, fakeDb, settingsRow, type FakeQuery } from "./fake-db";

const log = (review: string, n = 0) => ({ review, rating: 3, card_id: CARD_IDS[n % 3], context: "study" });

function statsDb(logs: Array<ReturnType<typeof log>>, studyDays: string[] = []) {
  return fakeDb({
    tables: {
      projects: () => ({ data: [{ id: "deck-1", name: "Biology", deck_name: null }] }),
      user_study_settings: () => ({ data: [settingsRow({ timezone: "America/Los_Angeles" })] }),
      review_logs: (query: FakeQuery) => {
        if (query.head) return { data: null, count: logs.length };
        const since = query.filters.find(([method, column]) => method === "gte" && column === "review");
        return { data: logs.filter((row) => !since || row.review >= String(since[2])) };
      },
    },
    rpcs: { get_user_study_days: () => ({ data: studyDays.map((day) => ({ day })) }) },
  });
}

describe("getAdvancedStats", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // 6:30 pm on Dec 1 in Los Angeles; already Dec 2 on a UTC server.
    vi.setSystemTime(new Date("2026-12-02T02:30:00.000Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("counts the streak from study days, however many reviews a week holds", async () => {
    // 1,500 reviews this evening: more than one response of logs can carry.
    const logs = Array.from({ length: 1500 }, (_, n) => log("2026-12-02T01:00:00.000Z", n));
    const { supabase, rpcCalls } = statsDb(logs, consecutiveDays("2026-12-01", 40));

    const stats = await getAdvancedStats(supabase, "user-1", null, 7);

    expect(stats.streak).toBe(40);
    expect(rpcCalls.map((call) => call.name)).toEqual(["get_user_study_days"]);
    expect(stats.total_reviews).toBe(1500);
  });

  it("puts reviews and due cards on the user's study days", async () => {
    const logs = [
      log("2026-12-02T01:00:00.000Z"), // 5 pm on Dec 1
      log("2026-12-01T10:00:00.000Z"), // 2 am on Dec 1: before the rollover, Nov 30
    ];
    const { supabase } = statsDb(logs);

    const stats = await getAdvancedStats(supabase, "user-1", null, 7);

    expect(stats.reviews_per_day.map((day) => day.date)).toEqual(
      consecutiveDays("2026-12-01", 7).reverse(),
    );
    expect(stats.reviews_per_day.slice(-2)).toEqual([
      { date: "2026-11-30", count: 1 },
      { date: "2026-12-01", count: 1 },
    ]);
    expect(stats.due_forecast[0]!.date).toBe("2026-12-01");
  });

  it("reads one deck through the join, never a list of its card ids", async () => {
    const logs = [
      log("2026-12-02T01:00:00.000Z"),
      log("2026-12-01T01:00:00.000Z"),
      log("2026-11-30T01:00:00.000Z"),
      // Before the range shown, but part of the streak.
      log("2026-11-20T01:00:00.000Z"),
    ];
    const { supabase, queries, rpcCalls } = statsDb(logs);

    const stats = await getAdvancedStats(supabase, "user-1", "deck-1", 7);

    const logQueries = queries.filter((query) => query.table === "review_logs");
    expect(logQueries.length).toBeGreaterThan(0);
    for (const query of logQueries) {
      expect(query.filters).toContainEqual(["eq", "cards.generation_jobs.sources.project_id", "deck-1"]);
      expect(query.filters.some(([method]) => method === "in")).toBe(false);
      expect(query.select).toContain("cards!inner");
    }
    // The deck's own streak: Nov 29, Nov 30 and Dec 1 in Los Angeles.
    expect(stats.streak).toBe(3);
    expect(rpcCalls).toEqual([]);
    expect(stats.reviews_30d).toBe(3);
    expect(stats.total_reviews).toBe(4);
  });
});
