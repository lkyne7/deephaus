import { describe, expect, it, vi } from "vitest";

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: vi.fn(), setItem: vi.fn() },
}));

const { DEFAULT_CREATE_OPTIONS, generationSettings, parseCreateOptions } = await import(
  "../lib/create-options"
);

describe("parseCreateOptions", () => {
  it("defaults quality to medium for options saved before quality existed", () => {
    const saved = JSON.stringify({ detailLevel: "high", cardType: "cloze", autoTags: false });
    expect(parseCreateOptions(saved)).toMatchObject({
      detailLevel: "high",
      cardType: "cloze",
      autoTags: false,
      qualityLevel: "medium",
    });
  });

  it("keeps a saved quality level and drops an unknown one", () => {
    expect(parseCreateOptions(JSON.stringify({ qualityLevel: "high" })).qualityLevel).toBe("high");
    expect(parseCreateOptions(JSON.stringify({ qualityLevel: "ultra" })).qualityLevel).toBe("medium");
  });

  it("falls back to defaults on unreadable storage", () => {
    expect(parseCreateOptions("{not json")).toEqual(DEFAULT_CREATE_OPTIONS);
    expect(parseCreateOptions(null)).toEqual(DEFAULT_CREATE_OPTIONS);
  });
});

describe("Extra high detail", () => {
  it("is remembered on the phone and sent as High with the extra flag", () => {
    const options = parseCreateOptions(JSON.stringify({ detailLevel: "extra" }));
    expect(options.detailLevel).toBe("extra");
    expect(generationSettings(options)).toMatchObject({ detailLevel: "high", extraDetail: true });
    expect(generationSettings({ ...options, detailLevel: "high" })).toMatchObject({ detailLevel: "high", extraDetail: false });
  });
});

describe("generationSettings", () => {
  it("sends the quality level with every run", () => {
    expect(generationSettings({ ...DEFAULT_CREATE_OPTIONS, qualityLevel: "low" })).toMatchObject({
      detailLevel: "medium",
      qualityLevel: "low",
    });
  });

  it("sends hints on blanks only when blanks are being made, as the web does", () => {
    expect(generationSettings({ ...DEFAULT_CREATE_OPTIONS, cardType: "basic" }).clozeHints).toBe(false);
    expect(generationSettings({ ...DEFAULT_CREATE_OPTIONS, cardType: "both" }).clozeHints).toBe(true);
    expect(
      generationSettings({ ...DEFAULT_CREATE_OPTIONS, cardType: "cloze", clozeHints: false }).clozeHints,
    ).toBe(false);
  });
});

describe("parseCreateOptions clozeHints", () => {
  it("defaults hints on and keeps a saved choice", () => {
    expect(parseCreateOptions(JSON.stringify({})).clozeHints).toBe(true);
    expect(parseCreateOptions(JSON.stringify({ clozeHints: false })).clozeHints).toBe(false);
    expect(parseCreateOptions(JSON.stringify({ clozeHints: "yes" })).clozeHints).toBe(true);
  });
});

const {
  accountExamLabel,
  createOptionsFromNewDeckSettings,
  examChoiceLabel,
  newDeckDefaultsSummary,
  newDeckSettingsFromOptions,
} = await import("../lib/create-options");
const { newDeckSettingsFrom } = await import("@deephaus/shared");

describe("Exam in Create", () => {
  it("follows Settings by default and is remembered when chosen", () => {
    expect(DEFAULT_CREATE_OPTIONS.targetExam).toBeNull();
    expect(parseCreateOptions(JSON.stringify({ targetExam: "nclex" })).targetExam).toBe("nclex");
    expect(parseCreateOptions(JSON.stringify({ targetExam: "bar_exam" })).targetExam).toBeNull();
  });

  it("is sent only when chosen, so a deck's own exam is never cleared", () => {
    expect(generationSettings(DEFAULT_CREATE_OPTIONS)).not.toHaveProperty("targetExam");
    expect(generationSettings({ ...DEFAULT_CREATE_OPTIONS, targetExam: "ukmla" })).toMatchObject({
      targetExam: "ukmla",
    });
  });

  it("names the exam in Settings, None, or From Settings while unknown", () => {
    expect(accountExamLabel("usmle_step1")).toBe("USMLE Step 1");
    expect(accountExamLabel(null)).toBe("None");
    expect(accountExamLabel(undefined)).toBeUndefined();
    expect(examChoiceLabel(null, "pance")).toBe("PANCE");
    expect(examChoiceLabel(null, undefined)).toBe("From Settings");
    expect(examChoiceLabel("naplex", "pance")).toBe("NAPLEX");
  });
});

describe("New deck defaults", () => {
  const saved = newDeckSettingsFrom({
    cardTypes: ["basic", "cloze"],
    detailLevel: "high",
    extraDetail: true,
    qualityLevel: "high",
    focusPreset: "application",
    autoTags: false,
    clozeHints: true,
    clozeOneByOne: true,
    autoImageOcclusion: true,
  });

  it("become composer options, keeping the composer's exam", () => {
    const options = createOptionsFromNewDeckSettings(saved, { ...DEFAULT_CREATE_OPTIONS, targetExam: "mccqe" });
    expect(options).toEqual({
      detailLevel: "extra",
      qualityLevel: "high",
      cardType: "both",
      focusPreset: saved.focusPreset,
      autoTags: false,
      clozeHints: true,
      clozeOneByOne: true,
      targetExam: "mccqe",
    });
  });

  it("map single card types and keep the composer's choice when there are no text cards", () => {
    expect(createOptionsFromNewDeckSettings({ ...saved, cardTypes: ["cloze"] }).cardType).toBe("cloze");
    expect(createOptionsFromNewDeckSettings({ ...saved, cardTypes: ["basic"] }).cardType).toBe("basic");
    expect(
      createOptionsFromNewDeckSettings({ ...saved, cardTypes: [] }, { ...DEFAULT_CREATE_OPTIONS, cardType: "cloze" })
        .cardType,
    ).toBe("cloze");
  });

  it("round-trip through the composer options, keeping image occlusion", () => {
    const options = createOptionsFromNewDeckSettings(saved);
    expect(newDeckSettingsFromOptions(options, saved)).toEqual(saved);
    const changed = newDeckSettingsFromOptions({ ...options, cardType: "basic", detailLevel: "low" }, saved);
    expect(changed).toMatchObject({
      cardTypes: ["basic"],
      detailLevel: "low",
      extraDetail: false,
      autoImageOcclusion: true,
    });
  });

  it("keep image-occlusion-only card types until the card type changes", () => {
    const occlusionOnly = { ...saved, cardTypes: [] };
    const options = createOptionsFromNewDeckSettings(occlusionOnly);
    expect(newDeckSettingsFromOptions({ ...options, autoTags: true }, occlusionOnly).cardTypes).toEqual([]);
    expect(newDeckSettingsFromOptions({ ...options, cardType: "cloze" }, occlusionOnly).cardTypes).toEqual(["cloze"]);
  });

  it("start from nothing with plain card types and no image occlusion", () => {
    expect(newDeckSettingsFromOptions(DEFAULT_CREATE_OPTIONS, null)).toMatchObject({
      cardTypes: ["basic"],
      autoImageOcclusion: false,
      detailLevel: "medium",
      extraDetail: false,
      qualityLevel: "medium",
    });
  });

  it("are summed up for the Settings row", () => {
    expect(newDeckDefaultsSummary(null)).toBe("Not set");
    expect(newDeckDefaultsSummary(saved)).toBe("High effort, Both");
  });
});
