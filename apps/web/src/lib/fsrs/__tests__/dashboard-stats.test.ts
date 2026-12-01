import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/data/server-auth", () => ({
  fetchUserProjects: vi.fn(async () => [
    // As every new deck is made: it follows the study defaults.
    { id: "deck-1", name: "Biology", deck_name: null, settings: { useGlobalFsrsSettings: true, newCardsPerDay: 10 } },
  ]),
}));
vi.mock("@/lib/community/deck-origin", () => ({
  fetchCommunitySubscriptionIds: vi.fn(async () => new Set<string>()),
  fetchPublishedProjectIds: vi.fn(async () => new Set<string>()),
}));

import { getDashboardStats, getReviewHeatmap } from "@/lib/fsrs/stats";
import { consecutiveDays, fakeDb, settingsRow } from "./fake-db";

const counts = { project_id: "deck-1", card_count: 120, due_count: 12, new_card_count: 100, new_studied_today: 10, last_review: null };

function dashboardDb(options: { studyDays: string[]; allStudyDays?: string[]; summaries?: boolean }) {
  return fakeDb({
    tables: {
      user_study_settings: () => ({ data: [settingsRow({ new_cards_per_day: 25 })] }),
      user_stats: () => ({ data: [{ review_log_count: 400 }] }),
    },
    rpcs: {
      get_dashboard_metrics: () => ({
        data: {
          per_deck: [counts],
          state_breakdown: { new: 100, learning: 2, review: 18, relearning: 0 },
          total_cards: 120,
          reviewed_today: 10,
          recent_total: 50,
          recent_passed: 45,
          cards_learned_today: 10,
          study_days: options.studyDays,
        },
      }),
      ...(options.summaries === false
        ? {}
        : {
            get_study_deck_summaries: () => ({
              data: [
                {
                  ...counts,
                  learning_due_count: 2,
                  review_due_count: 10,
                  // Three of the ten due reviews are siblings spacing holds back.
                  review_due_cards_spaced: 7,
                  new_cards_spaced: 90,
                  reviews_today: 0,
                },
              ],
            }),
          }),
      get_user_study_days: () => ({ data: (options.allStudyDays ?? []).map((day) => ({ day })) }),
    },
  });
}

describe("getDashboardStats", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T20:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("counts a deck's day as a session serves it", async () => {
    const { supabase } = dashboardDb({ studyDays: consecutiveDays("2026-12-01", 3) });

    const stats = await getDashboardStats(supabase, "user-1");

    // 25 new a day in the study defaults, 10 studied: 15 left, not the
    // built-in 10 a day (which would leave none). Due leaves out spaced siblings.
    expect(stats.per_deck[0]).toMatchObject({ deck_id: "deck-1", due: 9, new: 15, total: 120 });
    expect(stats).toMatchObject({ due_now: 9, new_today_remaining: 15, streak: 3 });
  });

  it("still uses the study defaults when only the metrics rows are there", async () => {
    const { supabase } = dashboardDb({ studyDays: [], summaries: false });

    const stats = await getDashboardStats(supabase, "user-1");

    expect(stats.per_deck[0]).toMatchObject({ due: 12, new: 15 });
  });

  it("counts a streak past the 200 days the metrics look back", async () => {
    const { supabase, rpcCalls } = dashboardDb({
      studyDays: consecutiveDays("2026-12-01", 201),
      allStudyDays: consecutiveDays("2026-12-01", 300),
    });

    const stats = await getDashboardStats(supabase, "user-1");

    expect(stats.streak).toBe(300);
    expect(rpcCalls.filter((call) => call.name === "get_user_study_days")).toHaveLength(1);
  });
});

describe("getReviewHeatmap", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // 6:30 pm on Dec 1 in Los Angeles; already Dec 2 on a UTC server.
    vi.setSystemTime(new Date("2026-12-02T02:30:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("buckets reviews and due cards by the user's study days", async () => {
    const { supabase, rpcCalls, queries } = fakeDb({
      tables: {
        user_study_settings: () => ({
          data: [settingsRow({ timezone: "America/Los_Angeles" })],
        }),
        card_reviews: () => ({
          data: [
            { due: "2026-12-02T20:00:00Z" }, // noon on Dec 2
            { due: "2026-12-03T02:00:00Z" }, // 6 pm on Dec 2
            { due: "2026-12-03T10:00:00Z" }, // 2 am on Dec 3: before the rollover
            { due: "2026-12-03T20:00:00Z" },
          ],
        }),
      },
      rpcs: {
        review_counts_by_day: () => ({ data: [{ day: "2026-12-01", count: 80 }] }),
      },
    });

    const heatmap = await getReviewHeatmap(supabase, "user-1", 2026);

    expect(heatmap).toEqual({
      year: 2026,
      today: "2026-12-01",
      counts: { "2026-12-01": 80 },
      forecast: { "2026-12-02": 3, "2026-12-03": 1 },
    });
    // The year and tomorrow begin at the user's 4 am, not at UTC midnight.
    expect(rpcCalls[0]!.args).toEqual({
      p_user_id: "user-1",
      p_start: "2026-01-01T12:00:00.000Z",
      p_end: "2026-12-02T02:30:00.000Z",
    });
    const due = queries.find((query) => query.table === "card_reviews")!;
    expect(due.filters).toContainEqual(["gte", "due", "2026-12-02T12:00:00.000Z"]);
    expect(due.filters).toContainEqual(["lte", "due", "2027-01-01T11:59:59.999Z"]);
  });
});
