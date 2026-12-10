import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/perf/with-api-timing", () => ({
  withApiTiming: <T,>(handler: T) => handler,
}));

const { requireUser, loadGlobalStudySettings, saveGlobalStudySettings, invalidateUserStudyCaches } =
  vi.hoisted(() => ({
    requireUser: vi.fn(),
    loadGlobalStudySettings: vi.fn(),
    saveGlobalStudySettings: vi.fn(),
    invalidateUserStudyCaches: vi.fn(),
  }));

vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({})) }));
vi.mock("@/lib/cache/invalidate", () => ({ invalidateUserStudyCaches }));
vi.mock("@/lib/fsrs/scheduler", () => ({ loadUserWeights: vi.fn() }));
vi.mock("@/lib/fsrs/optimizer-readiness", () => ({ getOptimizerReadiness: vi.fn() }));
vi.mock("@/lib/fsrs/user-study-settings", () => ({
  DEFAULT_GLOBAL_STUDY_SETTINGS: {},
  loadGlobalStudySettings,
  saveGlobalStudySettings,
}));

import { PATCH } from "@/app/api/fsrs/settings/route";

const saved = (timezone: string | null) => ({
  easyDays: ["normal", "normal", "normal", "normal", "normal", "normal", "normal"],
  desiredRetention: 0.9,
  newCardsPerDay: 25,
  dayStartHour: 4,
  timezone,
  reviewOrder: {
    spaceOutSiblings: true,
    newCardPosition: "after",
    newCardPlacement: "end",
    reviewSortOrder: "due",
    maxReviewsPerDay: null,
  },
});

const patch = (body: unknown) =>
  PATCH(
    new Request("https://app.test/api/fsrs/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

describe("PATCH /api/fsrs/settings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUser.mockResolvedValue({ user: { id: "user-1" }, response: null });
  });

  it("saves the browser's timezone for a student who has none", async () => {
    loadGlobalStudySettings.mockResolvedValue(saved(null));

    const res = await patch({ timezone: "Australia/Sydney", onlyIfUnset: true });

    expect(res.status).toBe(200);
    expect((await res.json()).timezone).toBe("Australia/Sydney");
    // Only the timezone moves; the other settings are written back as they were.
    expect(saveGlobalStudySettings).toHaveBeenCalledWith({}, "user-1", {
      ...saved(null),
      timezone: "Australia/Sydney",
    });
    expect(invalidateUserStudyCaches).toHaveBeenCalledWith("user-1");
  });

  it("leaves a saved timezone alone when a device only offers its own", async () => {
    loadGlobalStudySettings.mockResolvedValue(saved("America/New_York"));

    const res = await patch({ timezone: "Europe/Paris", onlyIfUnset: true });

    expect(res.status).toBe(200);
    expect((await res.json()).timezone).toBe("America/New_York");
    expect(saveGlobalStudySettings).not.toHaveBeenCalled();
    expect(invalidateUserStudyCaches).not.toHaveBeenCalled();
  });

  it("still replaces the timezone when Study settings are saved", async () => {
    loadGlobalStudySettings.mockResolvedValue(saved("America/New_York"));

    const res = await patch({ newCardsPerDay: 30, timezone: "Europe/Paris" });

    expect(res.status).toBe(200);
    expect(saveGlobalStudySettings).toHaveBeenCalledWith({}, "user-1", {
      ...saved("America/New_York"),
      newCardsPerDay: 30,
      timezone: "Europe/Paris",
    });
  });

  it("saves where new cards are added and leaves the rest of the review order", async () => {
    loadGlobalStudySettings.mockResolvedValue(saved(null));

    const res = await patch({ reviewOrder: { newCardPlacement: "start" } });

    expect(res.status).toBe(200);
    expect(saveGlobalStudySettings).toHaveBeenCalledWith({}, "user-1", {
      ...saved(null),
      reviewOrder: { ...saved(null).reviewOrder, newCardPlacement: "start" },
    });
    expect((await patch({ reviewOrder: { newCardPlacement: "middle" } })).status).toBe(400);
  });

  it("rejects a body with nothing to change", async () => {
    loadGlobalStudySettings.mockResolvedValue(saved(null));

    expect((await patch({ onlyIfUnset: true })).status).toBe(400);
    expect(saveGlobalStudySettings).not.toHaveBeenCalled();
  });
});
