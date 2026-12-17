import { describe, expect, it } from "vitest";
import { generationPreferencesFromRow, learnerFor, newDeckSettingsFrom, withLearner } from "@deephaus/shared";

describe("learner exam and region", () => {
  it("uses the deck's own exam over the account's", () => {
    expect(learnerFor({ targetExam: "usmle_step2" }, { targetExam: "usmle_step1", region: null }).targetExam).toBe(
      "usmle_step2",
    );
    expect(learnerFor({}, { targetExam: "usmle_step1", region: null }).targetExam).toBe("usmle_step1");
    expect(learnerFor({}, null)).toEqual({ targetExam: null, region: null });
  });

  it("uses the account's region over a deck's older one, which stays a fallback", () => {
    expect(learnerFor({ region: "uk" }, { targetExam: null, region: "canada" }).region).toBe("canada");
    expect(learnerFor({ region: "uk" }, { targetExam: null, region: null }).region).toBe("uk");
  });

  it("fills a run's settings without inventing values", () => {
    const settings: { qualityLevel: "high"; targetExam?: null; region?: null } = { qualityLevel: "high" };
    const filled = withLearner(settings, { targetExam: "nclex", region: "us" });
    expect(filled).toMatchObject({ qualityLevel: "high", targetExam: "nclex", region: "us" });
    expect(withLearner({}, null)).toEqual({ targetExam: undefined, region: undefined });
  });
});

describe("stored preferences", () => {
  it("reads unknown values as unset", () => {
    expect(generationPreferencesFromRow({ target_exam: "bar_exam", card_region: "mars", new_deck_settings: "x" })).toEqual({
      targetExam: null,
      region: null,
      newDeckSettings: null,
    });
    expect(generationPreferencesFromRow(null).targetExam).toBeNull();
  });

  it("keeps only the new-deck fields, normalized", () => {
    const settings = newDeckSettingsFrom({
      cardTypes: ["cloze"],
      qualityLevel: "high",
      detailLevel: "high",
      extraDetail: true,
      targetExam: "ukmla",
      newCardsPerDay: 50,
    });
    expect(settings).toMatchObject({ cardTypes: ["cloze"], qualityLevel: "high", detailLevel: "high", extraDetail: true });
    expect(settings).not.toHaveProperty("targetExam");
    expect(settings).not.toHaveProperty("newCardsPerDay");
  });
});
