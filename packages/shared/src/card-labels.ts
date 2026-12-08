import type { CardMix, CardType, DetailLevel, QualityLevel } from "./schemas.js";

/** Per-card editor type control (basic, cloze, image occlusion). */
export const CARD_EDITOR_TYPE_OPTIONS: Array<{
  value: CardType;
  shortLabel: string;
  icon: string;
}> = [
  { value: "basic", shortLabel: "Front/Back", icon: "ri-question-answer-line" },
  { value: "cloze", shortLabel: "Fill-in-the-Blank", icon: "ri-input-method-line" },
  { value: "image-occlusion", shortLabel: "Occlusion", icon: "ri-image-line" },
];

export const CARD_MIX_OPTIONS: Array<{ value: CardMix; label: string }> = [
  { value: "basic", label: "Front/Back (Basic)" },
  { value: "cloze", label: "Fill-in-the-Blank (Cloze)" },
];

/** Selectable text card types when generating a deck. */
export type GenerationCardType = CardMix;

export const GENERATION_CARD_TYPE_OPTIONS: Array<{
  value: GenerationCardType;
  label: string;
  description: string;
  icon: string;
}> = [
  {
    value: "basic",
    label: "Front/Back",
    description: "Classic question and answer cards.",
    icon: "ri-question-answer-line",
  },
  {
    value: "cloze",
    label: "Fill-in-the-Blank",
    description: "Hide key terms inside a sentence.",
    icon: "ri-input-method-line",
  },
];

/**
 * The picture card type offered beside the text types when generating. It is
 * not a text type: turning it on makes cards from the labelled diagrams in a
 * source, on top of whichever text cards are chosen.
 */
export const IMAGE_OCCLUSION_GENERATION_OPTION = {
  label: "Image Occlusion",
  shortLabel: "Occlusion",
  description: "Turn labelled diagrams in your sources into cards that hide one label at a time.",
  icon: "ri-image-line",
} as const;

export const DETAIL_LEVEL_OPTIONS: Array<{ value: DetailLevel; label: string }> = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

/**
 * Product name for the model that writes cards, shown with the effort level
 * ("Haus 5.5 · Medium") the way chat apps show a model name. Bump the
 * version when the models behind the effort levels change.
 */
export const CARD_MODEL_NAME = "Haus 5.5";

export const QUALITY_LEVEL_OPTIONS: Array<{ value: QualityLevel; label: string; description: string }> = [
  { value: "low", label: "Low", description: "Quick drafts that go easy on your usage limit." },
  { value: "medium", label: "Medium", description: "Solid cards for everyday studying." },
  { value: "high", label: "High", description: "The most careful cards, covering more of each topic." },
];

/**
 * Credits charged per generated card at each quality level. Medium keeps the
 * original one credit per card. A run is charged at most its up-front estimate
 * (cards per 1,000 words for its detail level) times this rate, and models
 * write more cards than the estimate, so in practice the rate prices source
 * words. Measured model cost per 1,000 words (2026-11-08) against a Pro credit
 * worth about US$0.0018 gives break-even rates of 0.27 (low), 1.19 (medium)
 * and 8.0 (high) credits per estimated card; high keeps a margin above that.
 */
export const QUALITY_LEVEL_CREDITS_PER_CARD: Record<QualityLevel, number> = {
  low: 0.5,
  medium: 1,
  high: 10,
};

/** Whole credits for `cards` cards at a quality level (credits are integers). */
export function creditsForCards(cards: number, level: QualityLevel): number {
  if (cards <= 0) return 0;
  return Math.ceil(cards * QUALITY_LEVEL_CREDITS_PER_CARD[level]);
}

export function qualityLevelLabel(level: QualityLevel): string {
  return QUALITY_LEVEL_OPTIONS.find((o) => o.value === level)?.label ?? level;
}

export function cardMixLabel(mix: CardMix): string {
  return CARD_MIX_OPTIONS.find((o) => o.value === mix)?.label ?? mix;
}

/**
 * CSS chip class giving each card type a distinct color so Front/Back,
 * Fill-in-the-Blank, and Image Occlusion are identifiable at a glance.
 * Classes are defined in globals.css (with dark-mode variants).
 */
export function cardTypeChipClass(type: CardType): string {
  switch (type) {
    case "cloze":
      return "chip chip-card-cloze";
    case "image-occlusion":
      return "chip chip-card-occlusion";
    default:
      return "chip chip-card-basic";
  }
}

/**
 * Badge tone for each card type, mirroring `cardTypeChipClass` colors on the
 * web so card types read consistently on mobile (brand=teal, hard=purple,
 * orange). Values map to the mobile `BadgePill` tone union.
 */
export function cardTypeBadgeTone(type: CardType): "brand" | "hard" | "orange" {
  switch (type) {
    case "cloze":
      return "hard";
    case "image-occlusion":
      return "orange";
    default:
      return "brand";
  }
}

export function cardTypeLabel(type: CardType, style: "full" | "short" = "full"): string {
  if (style === "short") {
    return CARD_EDITOR_TYPE_OPTIONS.find((o) => o.value === type)?.shortLabel ?? type;
  }
  if (type === "basic") return "Front/Back";
  if (type === "image-occlusion") return "Occlusion";
  return "Fill-in-the-Blank";
}

export function detailLevelLabel(level: DetailLevel): string {
  return DETAIL_LEVEL_OPTIONS.find((o) => o.value === level)?.label ?? level;
}

/** Target card count per 1,000 words of source text. */
export const DETAIL_LEVEL_CARDS_PER_1K: Record<DetailLevel, number> = {
  low: 2,
  medium: 5,
  high: 10,
};

export function resolveDetailLevel(settings: {
  detailLevel?: DetailLevel;
  density?: number;
}): DetailLevel {
  if (settings.detailLevel) return settings.detailLevel;
  const density = settings.density ?? 5;
  if (density <= 3) return "low";
  if (density <= 7) return "medium";
  return "high";
}

export function detailLevelInstructions(level: DetailLevel): string {
  switch (level) {
    case "low":
      return "Detail level: LOW. Keep each card minimal — short question, short answer, and little or no extra context. Cover only the highest-yield facts.";
    case "high":
      return "Detail level: HIGH. Be thorough — finer-grained facts, richer answers, and useful context in the extra field (examples, brief explanations, source quotes when helpful).";
    default:
      return "Detail level: MEDIUM. Balance brevity with enough context to learn from each card. Include extra notes when they aid recall.";
  }
}

export function normalizeCardMix(mix: string | undefined): CardMix {
  if (mix === "cloze") return "cloze";
  return "basic";
}
