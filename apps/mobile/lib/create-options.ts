import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  DEFAULT_FOCUS_PRESET,
  DETAIL_LEVEL_OPTIONS,
  FOCUS_PRESET_OPTIONS,
  detailFields,
  qualityLevelSchema,
  type CardMix,
  type DetailChoice,
  type FocusPreset,
  type GenerationSettings,
  type QualityLevel,
} from "@deephaus/shared";

const STORAGE_KEY = "@deephaus/create-options";

export type CardTypeChoice = CardMix | "both";

/** The card options the Create composer remembers between sources. */
export type CreateOptions = {
  detailLevel: DetailChoice;
  /** Model strength; higher levels use more of the usage limit per card. */
  qualityLevel: QualityLevel;
  cardType: CardTypeChoice;
  focusPreset: FocusPreset;
  autoTags: boolean;
  /** Hints on fill-in-the-blank cards; only applies when blanks are chosen. */
  clozeHints: boolean;
  /** Lists and steps as one-by-one fill-in-the-blank cards; only with blanks. */
  clozeOneByOne: boolean;
};

export const DEFAULT_CREATE_OPTIONS: CreateOptions = {
  detailLevel: "medium",
  qualityLevel: "medium",
  cardType: "basic",
  focusPreset: DEFAULT_FOCUS_PRESET,
  autoTags: true,
  // On by default, as on the web.
  clozeHints: true,
  clozeOneByOne: false,
};

/** Fall back field by field, so a stale or partial value can't break Create. */
export function parseCreateOptions(raw: string | null): CreateOptions {
  try {
    const value = JSON.parse(raw ?? "{}") as Partial<CreateOptions>;
    const fallback = DEFAULT_CREATE_OPTIONS;
    return {
      detailLevel: DETAIL_LEVEL_OPTIONS.some((option) => option.value === value.detailLevel)
        ? (value.detailLevel as DetailChoice)
        : fallback.detailLevel,
      qualityLevel: qualityLevelSchema.safeParse(value.qualityLevel).data ?? fallback.qualityLevel,
      cardType: ["basic", "cloze", "both"].includes(value.cardType ?? "")
        ? (value.cardType as CardTypeChoice)
        : fallback.cardType,
      focusPreset: FOCUS_PRESET_OPTIONS.some((option) => option.value === value.focusPreset)
        ? (value.focusPreset as FocusPreset)
        : fallback.focusPreset,
      autoTags: typeof value.autoTags === "boolean" ? value.autoTags : fallback.autoTags,
      clozeHints: typeof value.clozeHints === "boolean" ? value.clozeHints : fallback.clozeHints,
      clozeOneByOne:
        typeof value.clozeOneByOne === "boolean" ? value.clozeOneByOne : fallback.clozeOneByOne,
    };
  } catch {
    return DEFAULT_CREATE_OPTIONS;
  }
}

export async function loadCreateOptions(): Promise<CreateOptions> {
  return parseCreateOptions(await AsyncStorage.getItem(STORAGE_KEY).catch(() => null));
}

export function saveCreateOptions(options: CreateOptions) {
  void AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(options)).catch(() => undefined);
}

/** The settings for one run. Instructions apply to that run only. */
export function generationSettings(
  options: CreateOptions,
  customInstructions?: string,
): Partial<GenerationSettings> {
  const both = options.cardType === "both";
  const instructions = customInstructions?.trim();
  return {
    ...detailFields(options.detailLevel),
    qualityLevel: options.qualityLevel,
    cardMix: both ? "basic" : (options.cardType as CardMix),
    cardTypes: both ? ["basic", "cloze"] : [options.cardType as CardMix],
    focusPreset: options.focusPreset,
    autoTags: options.autoTags,
    // As on the web: hints only mean something when blanks are being made.
    clozeHints: options.cardType !== "basic" && options.clozeHints,
    clozeOneByOne: options.cardType !== "basic" && options.clozeOneByOne,
    ...(instructions ? { customInstructions: instructions } : {}),
  };
}
