import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  DEFAULT_FOCUS_PRESET,
  DETAIL_LEVEL_OPTIONS,
  FOCUS_PRESET_OPTIONS,
  QUALITY_LEVEL_OPTIONS,
  detailChoice,
  detailFields,
  qualityLevelSchema,
  targetExamOption,
  targetExamSchema,
  type CardMix,
  type DetailChoice,
  type FocusPreset,
  type GenerationSettings,
  type NewDeckSettings,
  type QualityLevel,
  type TargetExam,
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
  /**
   * An exam for these runs instead of the one in Settings; null follows
   * Settings. Only a chosen exam is sent: these options belong to the device,
   * not the deck, so they never clear an exam a deck chose on the web.
   */
  targetExam: TargetExam | null;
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
  targetExam: null,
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
      targetExam: targetExamSchema.safeParse(value.targetExam).data ?? fallback.targetExam,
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
    ...(options.targetExam ? { targetExam: options.targetExam } : {}),
    ...(instructions ? { customInstructions: instructions } : {}),
  };
}

/** The card types a choice stands for, in the deck-settings shape. */
export function cardTypesFor(choice: CardTypeChoice): CardMix[] {
  return choice === "both" ? ["basic", "cloze"] : [choice];
}

/** The composer's card-type choice for some deck settings' card types. */
export function cardTypeChoiceFor(cardTypes: readonly CardMix[], fallback: CardTypeChoice): CardTypeChoice {
  const basic = cardTypes.includes("basic");
  const cloze = cardTypes.includes("cloze");
  if (basic && cloze) return "both";
  if (cloze) return "cloze";
  if (basic) return "basic";
  // No text cards (image occlusion only): the phone has no such choice.
  return fallback;
}

/**
 * The account's new deck defaults as composer options. The exam is not one
 * of them: it comes from Settings, or the composer's own choice (`base`).
 */
export function createOptionsFromNewDeckSettings(
  settings: NewDeckSettings,
  base: CreateOptions = DEFAULT_CREATE_OPTIONS,
): CreateOptions {
  return {
    detailLevel: detailChoice(settings),
    qualityLevel: settings.qualityLevel,
    cardType: cardTypeChoiceFor(settings.cardTypes, base.cardType),
    focusPreset: settings.focusPreset ?? DEFAULT_FOCUS_PRESET,
    autoTags: settings.autoTags,
    clozeHints: settings.clozeHints,
    clozeOneByOne: settings.clozeOneByOne,
    targetExam: base.targetExam,
  };
}

/**
 * Composer options as new deck defaults, over the saved ones. Card types the
 * phone can't show (image occlusion only) stay unless the card type changed,
 * and the image occlusion switch, which the phone doesn't have, is kept.
 */
export function newDeckSettingsFromOptions(
  options: CreateOptions,
  previous: NewDeckSettings | null,
): NewDeckSettings {
  const keepCardTypes =
    previous != null &&
    cardTypeChoiceFor(previous.cardTypes, DEFAULT_CREATE_OPTIONS.cardType) === options.cardType;
  return {
    cardTypes: keepCardTypes ? previous.cardTypes : cardTypesFor(options.cardType),
    autoImageOcclusion: previous?.autoImageOcclusion ?? false,
    clozeHints: options.clozeHints,
    clozeOneByOne: options.clozeOneByOne,
    autoTags: options.autoTags,
    ...detailFields(options.detailLevel),
    qualityLevel: options.qualityLevel,
    focusPreset: options.focusPreset,
  };
}

/** Card types as the web names them; "Both" makes front/back and blanks. */
export const CARD_TYPE_LABELS: Record<CardTypeChoice, string> = {
  basic: "Front/Back",
  cloze: "Fill-in-the-Blank",
  both: "Both",
};

/** New deck defaults in a few words, for Settings' row: "Medium effort, Both". */
export function newDeckDefaultsSummary(settings: NewDeckSettings | null): string {
  if (!settings) return "Not set";
  const options = createOptionsFromNewDeckSettings(settings);
  const effort = QUALITY_LEVEL_OPTIONS.find((option) => option.value === options.qualityLevel)?.label;
  return `${effort ?? "Medium"} effort, ${CARD_TYPE_LABELS[options.cardType]}`;
}

/**
 * The account's exam as Create shows it: its name, "None" when Settings has
 * none, or undefined while it isn't known (offline).
 */
export function accountExamLabel(accountExam: TargetExam | null | undefined): string | undefined {
  if (accountExam === undefined) return undefined;
  return targetExamOption(accountExam)?.label ?? "None";
}

/** The exam the composer's runs are written for, as its menu shows it. */
export function examChoiceLabel(
  targetExam: TargetExam | null,
  accountExam: TargetExam | null | undefined,
): string {
  if (targetExam) return targetExamOption(targetExam)?.label ?? "From Settings";
  return accountExamLabel(accountExam) ?? "From Settings";
}
