import { beforeEach, describe, expect, it, vi } from "vitest";

const { createTextSource, runGenerationJob, updateUser, getUser, upsert, projectInsert, projectDelete } = vi.hoisted(
  () => ({
    createTextSource: vi.fn(),
    runGenerationJob: vi.fn(),
    updateUser: vi.fn(),
    getUser: vi.fn(),
    upsert: vi.fn(),
    projectInsert: vi.fn(),
    projectDelete: vi.fn(),
  }),
);

vi.mock("@/lib/jobs/run-generation", () => ({ createTextSource, runGenerationJob }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser, updateUser },
    from: (table: string) => {
      if (table === "user_study_settings") return { upsert };
      if (table === "projects") {
        return {
          insert: (row: unknown) => {
            projectInsert(row);
            return { select: () => ({ single: async () => ({ data: { id: "deck-1", deck_name: "Exam Prep starter" }, error: null }) }) };
          },
          delete: () => ({
            eq: (column: string, id: string) => ({
              eq: async (ownerColumn: string, owner: string) => {
                projectDelete({ [column]: id, [ownerColumn]: owner });
                return { error: null };
              },
            }),
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    },
  }),
}));

import { completeOnboardingAction, generateOnboardingDeckAction } from "@/lib/onboarding/actions";

beforeEach(() => {
  vi.clearAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
  updateUser.mockResolvedValue({ error: null });
  upsert.mockResolvedValue({ error: null });
  createTextSource.mockResolvedValue({ id: "source-1" });
});

describe("completeOnboardingAction", () => {
  it("saves the daily goal as the account's new cards per day", async () => {
    expect(await completeOnboardingAction({ goal: "exam", daily: 50 })).toEqual({ ok: true });
    expect(upsert).toHaveBeenCalledWith(
      { user_id: "user-1", new_cards_per_day: 50 },
      { onConflict: "user_id" },
    );
    expect(updateUser).toHaveBeenCalledWith({
      data: expect.objectContaining({ onboarding_completed: true }),
    });
  });

  it("keeps the goal inside the limits the Study settings accept", async () => {
    await completeOnboardingAction({ goal: "exam", daily: 5000 });
    await completeOnboardingAction({ goal: "exam", daily: -3 });
    await completeOnboardingAction({ goal: "exam", daily: 12.6 });
    expect(upsert.mock.calls.map(([row]) => row.new_cards_per_day)).toEqual([200, 0, 13]);
  });

  it("still completes onboarding when the goal cannot be saved", async () => {
    upsert.mockResolvedValue({ error: { message: "down" } });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(await completeOnboardingAction({ goal: "exam", daily: 20 })).toEqual({ ok: true });
    errors.mockRestore();

    upsert.mockClear();
    expect(await completeOnboardingAction({ goal: "exam", daily: Number.NaN })).toEqual({ ok: true });
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("generateOnboardingDeckAction", () => {
  const card = { id: "card-1", type: "basic", front: "Q", back: "A", cloze_text: null };

  it("keeps the starter deck when cards were written, without the unused daily goal key", async () => {
    runGenerationJob.mockResolvedValue({ job: { status: "ready" }, cards: [card] });
    const result = await generateOnboardingDeckAction({ goal: "exam", daily: 30 }, "Some notes to study from.");
    expect(result.data).toMatchObject({ projectId: "deck-1", cardCount: 1 });
    expect(projectInsert).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: "user-1", settings: { cardMix: "both", density: 5 } }),
    );
    expect(projectDelete).not.toHaveBeenCalled();
  });

  it("deletes the empty starter deck when generation fails", async () => {
    runGenerationJob.mockResolvedValue({ job: { status: "failed", error: "Model unavailable" }, cards: [] });
    const result = await generateOnboardingDeckAction({ goal: "exam", daily: 30 }, "Some notes to study from.");
    expect(result).toEqual({ error: "Model unavailable" });
    expect(projectDelete).toHaveBeenCalledWith({ id: "deck-1", user_id: "user-1" });
  });

  it("deletes it when no cards came back or the run threw", async () => {
    runGenerationJob.mockResolvedValue({ job: { status: "ready" }, cards: [] });
    expect((await generateOnboardingDeckAction({ goal: "exam", daily: 30 }, "Some notes to study from.")).error).toMatch(
      /No cards/,
    );
    runGenerationJob.mockRejectedValue(new Error("AI credits exhausted."));
    expect((await generateOnboardingDeckAction({ goal: "exam", daily: 30 }, "Some notes to study from.")).error).toBe(
      "AI credits exhausted.",
    );
    expect(projectDelete).toHaveBeenCalledTimes(2);
  });

  it("creates nothing for empty text", async () => {
    expect(await generateOnboardingDeckAction({ goal: "exam", daily: 30 }, "   ")).toEqual({
      error: "Paste some text to generate a deck.",
    });
    expect(projectInsert).not.toHaveBeenCalled();
  });
});
