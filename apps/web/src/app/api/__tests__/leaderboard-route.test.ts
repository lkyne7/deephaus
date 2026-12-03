import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/perf/with-api-timing", () => ({
  withApiTiming: <T,>(handler: T) => handler,
}));

const { requireUser, createServiceClient } = vi.hoisted(() => ({
  requireUser: vi.fn(),
  createServiceClient: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient }));

import { GET } from "@/app/api/stats/leaderboard/route";

function request(query: Record<string, string> = {}) {
  const search = new URLSearchParams(query).toString();
  return new Request(`https://app.test/api/stats/leaderboard${search ? `?${search}` : ""}`);
}

function row(place: number, user: string, value: number, rank = place, total = 40) {
  return { user_id: user, username: user.replace("user-", "u"), value, rank, place, total };
}

const TOP = [row(1, "user-2", 120), row(2, "user-1", 80), row(3, "user-3", 60)];

describe("GET /api/stats/leaderboard", () => {
  const rpc = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    requireUser.mockResolvedValue({ user: { id: "user-1" }, response: null });
    createServiceClient.mockReturnValue({ rpc });
    rpc.mockResolvedValue({ data: TOP, error: null });
  });

  it("rejects invalid periods and categories", async () => {
    expect((await GET(request({ period: "decade" }))).status).toBe(400);
    expect((await GET(request({ period: "week", category: "speed" }))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("ranks a category and says who to pass and who is behind", async () => {
    const response = await GET(request({ period: "week", category: "learned" }));
    expect(response.status).toBe(200);
    const body = await response.json();

    expect(body.category).toBe("learned");
    expect(body.total).toBe(40);
    expect(body.entries).toHaveLength(3);
    expect(body.entries[1]).toMatchObject({ rank: 2, username: "u1", value: 80, reviews: 80, isMe: true });
    expect(body.me).toEqual({ rank: 2, value: 80, reviews: 80, percentile: 5 });
    expect(body.leader).toEqual({ rank: 1, username: "u2", value: 120 });
    expect(body.ahead).toEqual({ rank: 1, username: "u2", value: 120 });
    expect(body.behind).toEqual({ rank: 3, username: "u3", value: 60 });
    expect(body.around).toEqual([]);
    expect(JSON.stringify(body)).not.toContain("user-");

    expect(rpc).toHaveBeenCalledWith("get_leaderboard", {
      p_category: "learned",
      p_period_start: expect.any(String),
      p_max_rows: 10,
      p_user_id: "user-1",
      p_neighbors: 2,
      p_min_reviews: 50,
    });
  });

  it("returns the rows around a caller below the top", async () => {
    const top = Array.from({ length: 10 }, (_, i) => row(i + 1, `user-t${i}`, 500 - i * 10));
    const near = [row(18, "user-a", 140), row(19, "user-b", 130), row(20, "user-1", 120), row(21, "user-c", 120, 20), row(22, "user-d", 90)];
    rpc.mockResolvedValue({ data: [...top, ...near], error: null });

    const body = await (await GET(request({ period: "month", category: "reviews" }))).json();
    expect(body.entries).toHaveLength(10);
    expect(body.around.map((entry: { username: string }) => entry.username)).toEqual(["ua", "ub", "u1", "uc", "ud"]);
    expect(body.me.rank).toBe(20);
    expect(body.ahead).toEqual({ rank: 19, username: "ub", value: 130 });
    // Tied on rank 20, listed after the caller: level, not ahead.
    expect(body.behind).toEqual({ rank: 20, username: "uc", value: 120 });
    expect(body.leader.username).toBe("ut0");
  });

  it("has no leader or ahead for number one", async () => {
    rpc.mockResolvedValue({ data: [row(1, "user-1", 300), row(2, "user-2", 200)], error: null });
    const body = await (await GET(request({ category: "streak" }))).json();
    expect(body.me.rank).toBe(1);
    expect(body.leader).toBeNull();
    expect(body.ahead).toBeNull();
    expect(body.behind).toEqual({ rank: 2, username: "u2", value: 200 });
  });

  it("passes a null period start for all-time rankings", async () => {
    await GET(request({ period: "all", category: "reviews" }));
    expect(rpc).toHaveBeenCalledWith("get_leaderboard", expect.objectContaining({ p_period_start: null }));
  });

  it("keeps 25 rows for requests without a category (older phone builds)", async () => {
    await GET(request({ period: "week" }));
    expect(rpc).toHaveBeenCalledWith(
      "get_leaderboard",
      expect.objectContaining({ p_category: "reviews", p_max_rows: 25 }),
    );
  });

  it("returns a null me entry when the user is not ranked", async () => {
    rpc.mockResolvedValue({ data: [TOP[0]], error: null });
    const body = await (await GET(request({ period: "week", category: "retention" }))).json();
    expect(body.me).toBeNull();
    expect(body.leader).toEqual({ rank: 1, username: "u2", value: 120 });
  });

  it("falls back to the older reviews ranking before the migration", async () => {
    rpc.mockImplementation(async (name: string) =>
      name === "get_leaderboard"
        ? { data: null, error: { code: "PGRST202", message: "Could not find the function" } }
        : {
            data: [
              { user_id: "user-2", username: "ada", review_count: 120, rank: 1 },
              { user_id: "user-1", username: "luke_kyne", review_count: 80, rank: 2 },
            ],
            error: null,
          },
    );
    const body = await (await GET(request({ period: "week", category: "reviews" }))).json();
    expect(body.total).toBeNull();
    expect(body.me).toEqual({ rank: 2, value: 80, reviews: 80, percentile: null });
    expect(body.ahead).toEqual({ rank: 1, username: "ada", value: 120 });
    expect(rpc).toHaveBeenCalledWith("get_review_leaderboard", {
      period_start: expect.any(String),
      max_rows: 10,
      include_user_id: "user-1",
    });
  });

  it("does not fall back for other categories", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "Could not find the function" } });
    const response = await GET(request({ period: "week", category: "streak" }));
    expect(response.status).toBe(500);
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it("surfaces query failures as 500s", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    const response = await GET(request({ period: "week", category: "reviews" }));
    expect(response.status).toBe(500);
  });
});
