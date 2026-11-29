import { createOcclusionRectId, type OcclusionRect } from "@deephaus/shared";
import { modelLabel } from "./card-tutor.js";
import {
  parseGenerationModel,
  requestJson,
  type GenerationKeys,
  type GenerationModel,
  type JsonRequestImage,
} from "./generation-models.js";

/** Pixel box, top-left (x0, y0) to bottom-right (x1, y1). */
export interface PixelBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The picture as the model sees it; boxes are in this image's pixels. */
export interface OcclusionImageInput extends JsonRequestImage {
  width: number;
  height: number;
}

/** One OCR word, with its box in the model image's pixels. */
export interface OcclusionOcrWord {
  id: string;
  text: string;
  /** OCR line number; words on one line share it. */
  line: number;
  box: PixelBox;
}

export interface DetectedOcclusionLabel {
  text: string;
  box: PixelBox;
  /** "ocr" boxes are pixel-exact word boxes; "model" boxes were placed by the model. */
  source: "ocr" | "model";
}

export interface OcclusionLabelResult {
  labels: DetectedOcclusionLabel[];
  tokenUsage: number;
  model: string;
}

/**
 * The model that picks occlusion labels. OCR supplies exact word boxes; the
 * model decides which text is a label (not a title, caption or credit), joins
 * multi-word and two-line labels, fixes misreads and boxes labels OCR missed.
 *
 * Chosen on 2026-11-28 with apps/web/.imgtest/occlusion-bench (six synthetic
 * diagrams, 71 labels, including a blurred 26-label scan) at low effort:
 * - Claude Sonnet 5.5: 71/71 labels, no false positives, every mask fully
 *   covering its label, about 1¢ an image. Picked.
 * - Claude Opus 5.5: 71/71 too, at twice the price.
 * - GPT-6.1 Terra and GPT-6 Luna: 70/71; Claude Haiku 5.5: 70/71 with weaker
 *   boxes on text OCR missed.
 * - OCR heuristics alone (the old default): 51%, with titles and captions boxed.
 * - GPT-4o placing boxes itself (the old fallback): 0 boxes on target.
 * `OCCLUSION_MODEL` (for example `anthropic:claude-opus-5-5@low`) overrides it.
 */
export const OCCLUSION_MODEL: GenerationModel = { provider: "anthropic", model: "claude-sonnet-5-5", effort: "low" };
const OCCLUSION_OPENAI_STAND_IN: GenerationModel = { provider: "openai", model: "gpt-6.1-terra", effort: "low" };

export function resolveOcclusionModel(
  keys: GenerationKeys,
  env: Record<string, string | undefined> = process.env,
): GenerationModel | null {
  const chosen = parseGenerationModel(env.OCCLUSION_MODEL) ?? OCCLUSION_MODEL;
  if (chosen.provider === "anthropic" && !keys.anthropicApiKey) {
    return keys.openaiApiKey ? OCCLUSION_OPENAI_STAND_IN : null;
  }
  if (chosen.provider === "openai" && !keys.openaiApiKey) {
    return keys.anthropicApiKey ? OCCLUSION_MODEL : null;
  }
  return chosen;
}

const SYSTEM_PROMPT = [
  "You choose the study labels on a diagram for image-occlusion flashcards, the way Anki's Image Occlusion is used: each label gets hidden and the student recalls it.",
  "A label is printed text that names a part of the picture: a callout at the end of a leader line, a name written on a structure, a term in a box of a flowchart or cycle, an item in a labelled table.",
  "These are not labels: figure titles and figure numbers, captions and full sentences, source or credit lines, page numbers, scale bars and units, axis numbers, watermarks, logos. Text on an arrow between boxes (a by-product such as NADH or CO2) is a label only when it names a substance a student would be asked to recall; include it in that case.",
  "Read the image yourself and return every label in it: a diagram with 25 callouts needs 25 labels. For each label give its full text and a tight box around all of its text: x0,y0 top-left and x1,y1 bottom-right, in the image's pixels. A label can span two lines; never split one label into two.",
  "You also get OCR words with ids and pixel boxes, grouped by line. OCR often misses or misreads text, especially small, blurred, boxed or light-on-dark text. In `word_ids`, list the ids of the OCR words that are this label's own text, in reading order, or none if OCR missed them. Never attach a word from different text. Correct the label text when OCR misread it.",
  "Order labels top to bottom, then left to right.",
].join(" ");

const LABEL_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["labels"],
  properties: {
    labels: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["text", "word_ids", "x0", "y0", "x1", "y1"],
        properties: {
          text: { type: "string" },
          word_ids: { type: "array", items: { type: "string" } },
          x0: { type: "number" },
          y0: { type: "number" },
          x1: { type: "number" },
          y1: { type: "number" },
        },
      },
    },
  },
} as const;

function formatWords(words: OcclusionOcrWord[]): string {
  if (words.length === 0) return "(OCR found no words.)";
  const lines = new Map<number, OcclusionOcrWord[]>();
  for (const word of words) {
    const line = lines.get(word.line) ?? [];
    line.push(word);
    lines.set(word.line, line);
  }
  const round = (n: number) => Math.round(n);
  return [...lines.entries()]
    .map(
      ([line, lineWords]) =>
        `line ${line}: ` +
        lineWords
          .map((w) => `${w.id} ${JSON.stringify(w.text)} [${round(w.box.x0)},${round(w.box.y0)},${round(w.box.x1)},${round(w.box.y1)}]`)
          .join("  "),
    )
    .join("\n");
}

function unionBoxes(boxes: PixelBox[]): PixelBox {
  return boxes.reduce((a, b) => ({
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1),
  }));
}

const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

type RawLabel = { text?: string; word_ids?: string[]; x0?: number; y0?: number; x1?: number; y1?: number };

/**
 * Turn the model's labels into boxes. When the OCR words it named spell out
 * the whole label, their union is used: OCR boxes are pixel-exact. Otherwise
 * (OCR missed some or all of the words) the model's own box is used, widened
 * to take in any OCR words it named.
 */
export function labelsFromPicks(
  raw: { labels?: RawLabel[] },
  words: OcclusionOcrWord[],
  image: { width: number; height: number },
): DetectedOcclusionLabel[] {
  const byId = new Map(words.map((word) => [word.id, word]));
  const used = new Set<string>();
  const labels: DetectedOcclusionLabel[] = [];

  for (const pick of raw.labels ?? []) {
    const picked = (pick.word_ids ?? []).flatMap((id) => {
      const word = byId.get(id);
      if (!word || used.has(id)) return [];
      used.add(id);
      return [word];
    });
    const ocrText = picked.map((word) => word.text).join(" ");
    const text = pick.text?.trim() || ocrText;
    if (!text) continue;
    const ocrBox = picked.length ? unionBoxes(picked.map((word) => word.box)) : null;
    const ocrCoversLabel = ocrBox && letters(ocrText).length >= letters(text).length * 0.8;
    if (ocrBox && ocrCoversLabel) {
      labels.push({ text, box: ocrBox, source: "ocr" });
      continue;
    }

    const { x0, y0, x1, y1 } = pick;
    const hasBox = [x0, y0, x1, y1].every((n) => typeof n === "number" && Number.isFinite(n));
    let box: PixelBox | null = hasBox
      ? {
          x0: Math.max(0, Math.min(x0!, x1!)),
          y0: Math.max(0, Math.min(y0!, y1!)),
          x1: Math.min(image.width, Math.max(x0!, x1!)),
          y1: Math.min(image.height, Math.max(y0!, y1!)),
        }
      : null;
    if (box && (box.x1 - box.x0 < 2 || box.y1 - box.y0 < 2)) box = null;
    if (box && ocrBox) box = unionBoxes([box, ocrBox]);
    box ??= ocrBox;
    if (box) labels.push({ text, box, source: "model" });
  }
  return labels;
}

/** Ask the occlusion model which OCR words are study labels. Throws on provider errors. */
export async function pickOcclusionLabels(
  image: OcclusionImageInput,
  words: OcclusionOcrWord[],
  options: { model: GenerationModel; keys: GenerationKeys },
): Promise<OcclusionLabelResult> {
  const response = await requestJson(options.model, options.keys, {
    system: SYSTEM_PROMPT,
    user: `The image is ${image.width}×${image.height} pixels.\n\nOCR words:\n${formatWords(words)}`,
    schemaName: "occlusion_labels",
    schema: LABEL_SCHEMA as unknown as Record<string, unknown>,
    images: [{ mediaType: image.mediaType, data: image.data }],
    maxTokens: 16000,
  });
  if (response.error) throw new Error(response.error);
  if (!response.content) throw new Error("The model returned no labels.");
  const raw = JSON.parse(response.content) as { labels?: RawLabel[] };
  return {
    labels: labelsFromPicks(raw, words, image),
    tokenUsage: response.tokenUsage,
    model: modelLabel(options.model),
  };
}

/**
 * Normalised occlusion rects from pixel label boxes. Each box grows by a small
 * margin so a mask fully covers the glyphs, including ascenders and descenders.
 */
export function occlusionRectsFromLabels(
  labels: DetectedOcclusionLabel[],
  image: { width: number; height: number },
): OcclusionRect[] {
  return labels.map((label) => {
    const height = label.box.y1 - label.box.y0;
    const pad = Math.max(2, height * 0.18);
    const x0 = Math.max(0, label.box.x0 - pad);
    const y0 = Math.max(0, label.box.y0 - pad);
    const x1 = Math.min(image.width, label.box.x1 + pad);
    const y1 = Math.min(image.height, label.box.y1 + pad);
    return {
      id: createOcclusionRectId(),
      x: x0 / image.width,
      y: y0 / image.height,
      width: Math.max(0.01, (x1 - x0) / image.width),
      height: Math.max(0.01, (y1 - y0) / image.height),
      label: label.text || undefined,
      enabled: true,
    };
  });
}

/** Deterministic mock regions for dev without an API key. */
export function mockOcclusionRects(): OcclusionRect[] {
  const boxes = [
    { x: 0.08, y: 0.12, width: 0.35, height: 0.18, label: "Region A" },
    { x: 0.55, y: 0.1, width: 0.32, height: 0.2, label: "Region B" },
    { x: 0.15, y: 0.45, width: 0.4, height: 0.22, label: "Region C" },
    { x: 0.5, y: 0.5, width: 0.38, height: 0.25, label: "Region D" },
  ];
  return boxes.map((box) => ({ ...box, id: createOcclusionRectId(), enabled: true }));
}
