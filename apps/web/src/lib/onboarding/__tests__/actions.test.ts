import { beforeEach, describe, expect, it, vi } from "vitest";

const { updateUser, getUser, upsert } = vi.hoisted(() => ({
  updateUser: vi.fn(),
  getUser: vi.fn(),
  upsert: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser, updateUser },
    from: (table: string) => {
      if (table === "user_study_settings") return { upsert };
      throw new Error(`Unexpected table: ${table}`);
    },
  }),
}));

import { completeOnboardingAction } from "@/lib/onboarding/actions";

beforeEach(() => {
  vi.clearAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
  updateUser.mockResolvedValue({ error: null });
  upsert.mockResolvedValue({ error: null });
});

function savedAnswers() {
  return updateUser.mock.calls.at(-1)![0].data.onboarding;
}

describe("completeOnboardingAction", () => {
  it("turns the daily minutes into the account's new cards per day", async () => {
    expect(await completeOnboardingAction({ goal: "exam", minutes: 20, examDate: "2027-05-01" })).toEqual({
      ok: true,
    });
    expect(upsert).toHaveBeenCalledWith({ user_id: "user-1", new_cards_per_day: 8 }, { onConflict: "user_id" });
    expect(updateUser).toHaveBeenCalledWith({
      data: expect.objectContaining({ onboarding_completed: true }),
    });
    expect(savedAnswers()).toMatchObject({ goal: "exam", daily_minutes: 20, exam_date: "2027-05-01", platform: "web" });
  });

  it("keeps new cards a day inside the limits Study settings accept", async () => {
    await completeOnboardingAction({ goal: "lang", minutes: 10_000, examDate: null });
    await completeOnboardingAction({ goal: "lang", minutes: 1, examDate: null });
    expect(upsert.mock.calls.map(([row]) => row.new_cards_per_day)).toEqual([200, 2]);
  });

  it("only keeps an exam date for goals that have one, and only a real date", async () => {
    await completeOnboardingAction({ goal: "lang", minutes: 20, examDate: "2027-05-01" });
    expect(savedAnswers().exam_date).toBeNull();
    await completeOnboardingAction({ goal: "cert", minutes: 20, examDate: "next spring" });
    expect(savedAnswers().exam_date).toBeNull();
    await completeOnboardingAction({ goal: "cert", minutes: 20, examDate: "2027-02-10" });
    expect(savedAnswers().exam_date).toBe("2027-02-10");
  });

  it("still completes setup when the daily setting cannot be saved", async () => {
    upsert.mockResolvedValue({ error: { message: "down" } });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await completeOnboardingAction({ goal: "exam", minutes: 20, examDate: null })).toEqual({ ok: true });
    errors.mockRestore();

    upsert.mockClear();
    expect(await completeOnboardingAction({ goal: "exam", minutes: Number.NaN, examDate: null })).toEqual({
      ok: true,
    });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("reports an account error", async () => {
    updateUser.mockResolvedValue({ error: { message: "Auth down" } });
    expect(await completeOnboardingAction({ goal: "exam", minutes: 20, examDate: null })).toEqual({
      error: "Auth down",
    });
  });
});
