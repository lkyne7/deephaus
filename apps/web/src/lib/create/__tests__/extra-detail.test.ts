import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_FOCUS_PRESET,
  DETAIL_LEVEL_OPTIONS,
  detailChoice,
  detailFields,
  parseGenerationSettings,
} from "@deephaus/shared";

vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/jobs/processor", () => ({ processGenerationJob: vi.fn() }));
vi.mock("@/lib/credits/service", () => ({ releaseAiCredits: vi.fn(), reserveAiCredits: vi.fn() }));

import { choiceFromSettings, choiceSettingsPatch, DEFAULT_GENERATION_CHOICE } from "@/lib/create/generation-choice";
import { mergeSettings } from "@/lib/fsrs/settings";
import { estimateGenerationCredits } from "@/lib/jobs/run-generation";

describe("saving Extra high", () => {
  it("never stores a level that apps from before it can't read", () => {
    // Those apps fall back to default retention and daily limits for a deck whose settings don't parse.
    for (const { value } of DETAIL_LEVEL_OPTIONS) {
      const saved = mergeSettings(
        { detailLevel: "medium", desiredRetention: 0.85, newCardsPerDay: 30, paused: true },
        choiceSettingsPatch({ ...DEFAULT_GENERATION_CHOICE, detailLevel: value }),
      );
      expect(["low", "medium", "high"], value).toContain(saved.detailLevel);
      expect(saved).toMatchObject({ desiredRetention: 0.85, newCardsPerDay: 30, paused: true });
      expect(choiceFromSettings(JSON.parse(JSON.stringify(saved)), DEFAULT_FOCUS_PRESET).detailLevel, value).toBe(value);
    }
  });

  it("goes back to plain High, or any other level, when one is picked", () => {
    const extra = parseGenerationSettings(detailFields("extra"));
    for (const level of ["low", "medium", "high"] as const) {
      expect(detailChoice(mergeSettings(extra, detailFields(level)))).toBe(level);
      // An older app sends the level alone and means exactly that.
      expect(detailChoice(mergeSettings(extra, { detailLevel: level }))).toBe(level);
    }
    expect(detailChoice(mergeSettings(extra, { newCardsPerDay: 20 }))).toBe("extra");
    expect(detailChoice(parseGenerationSettings({ detailLevel: "medium", extraDetail: true }))).toBe("medium");
  });

  it("holds usage for the cards it will write", () => {
    const credits = (choice: "high" | "extra", source: { type: string; raw_text: string }) =>
      estimateGenerationCredits({ source, settings: parseGenerationSettings(detailFields(choice)) });
    const prose = {
      type: "text",
      raw_text: "The treaty ended the war and redrew several borders, though few of the people living there were asked. ".repeat(60),
    };
    expect(credits("extra", prose)).toBeGreaterThan(1.9 * credits("high", prose));
    expect(credits("extra", { type: "topic", raw_text: "Heart failure" })).toBe(40);
  });
});
