import {
  DEFAULT_FOCUS_PRESET,
  detailChoice,
  detailFields,
  parseGenerationSettings,
  type CardMix,
  type CardRegion,
  type DetailChoice,
  type FocusPreset,
  type QualityLevel,
  type TargetExam,
} from "@deephaus/shared";
import { cachedGenerationPreferences } from "@/lib/generation-preferences/client";

/** The generation controls in Create: what a deck remembers between runs. */
export type GenerationChoice = {
  detailLevel: DetailChoice;
  qualityLevel: QualityLevel;
  cardTypes: CardMix[];
  /** Also make image-occlusion cards from a source's labelled diagrams. */
  imageOcclusion: boolean;
  focusPreset: FocusPreset;
  /** The exam the deck is for, or null for none. Shapes medical cards. */
  targetExam: TargetExam | null;
  /** Units, drug names and spelling, or null to follow the source. */
  region: CardRegion | null;
  clozeHints: boolean;
  /** Write lists and sequences as one-by-one cloze cards. */
  clozeOneByOne: boolean;
  autoTags: boolean;
};

/** Where a new deck starts before any choice has been remembered. */
export const DEFAULT_GENERATION_CHOICE: GenerationChoice = {
  detailLevel: "medium",
  qualityLevel: "medium",
  cardTypes: ["basic"],
  imageOcclusion: false,
  focusPreset: DEFAULT_FOCUS_PRESET,
  targetExam: null,
  region: null,
  clozeHints: true,
  clozeOneByOne: false,
  autoTags: true,
};

const NEW_DECK_KEY = "deephaus.create.newDeckChoice";

/** The choice a deck's stored settings describe. */
export function choiceFromSettings(raw: unknown, fallbackFocus: FocusPreset): GenerationChoice {
  const parsed = parseGenerationSettings(raw ?? {});
  return {
    detailLevel: detailChoice(parsed),
    qualityLevel: parsed.qualityLevel,
    cardTypes: parsed.cardTypes.length > 0 ? parsed.cardTypes : ["basic"],
    imageOcclusion: parsed.autoImageOcclusion,
    focusPreset: parsed.focusPreset ?? fallbackFocus,
    targetExam: parsed.targetExam ?? null,
    region: parsed.region ?? null,
    clozeHints: parsed.clozeHints,
    clozeOneByOne: parsed.clozeOneByOne,
    autoTags: parsed.autoTags,
  };
}

/**
 * What a new deck starts with: the New deck defaults from Settings when the
 * learner saved some, else the last choice made for a new deck in this
 * browser. The exam starts at "from Settings" either way.
 */
export function readNewDeckChoice(fallbackFocus: FocusPreset): GenerationChoice | null {
  const account = cachedGenerationPreferences()?.newDeckSettings;
  if (account) return { ...choiceFromSettings(account, fallbackFocus), targetExam: null, region: null };
  try {
    const stored = window.localStorage.getItem(NEW_DECK_KEY);
    return stored ? choiceFromSettings(JSON.parse(stored), fallbackFocus) : null;
  } catch {
    return null;
  }
}

export function writeNewDeckChoice(choice: GenerationChoice): void {
  try {
    window.localStorage.setItem(NEW_DECK_KEY, JSON.stringify({ ...choice, ...detailFields(choice.detailLevel) }));
  } catch {
    // Without storage, new decks start from the defaults.
  }
}

/** Fields the deck PATCH accepts; `cardMix` keeps older clients reading the right type. */
export function choiceSettingsPatch(choice: GenerationChoice) {
  const { imageOcclusion, ...settings } = choice;
  return { ...settings, ...detailFields(choice.detailLevel), autoImageOcclusion: imageOcclusion, cardMix: choice.cardTypes[0] ?? "basic" };
}
