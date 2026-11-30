import { createCanvas, loadImage } from "@napi-rs/canvas";
import {
  occlusionRectsFromLabels,
  pickOcclusionLabels,
  resolveOcclusionModel,
  type GenerationKeys,
  type OcclusionImageInput,
  type OcclusionOcrWord,
} from "@deephaus/llm";
import type { OcclusionRect } from "@deephaus/shared";
import { detectOcclusionRectsByOcr, recognizeOcrWords } from "./ocr";

/** Longest edge sent to the model; larger images are scaled down (and cost more). */
const MODEL_MAX_EDGE = 1568;
/** Keep the encoded image comfortably under the providers' 5 MB per-image limit. */
const MODEL_MAX_BYTES = 3_500_000;

export type OcclusionDetection = {
  rects: OcclusionRect[];
  /** "model": OCR words picked by the occlusion model. "ocr": heuristics only. */
  engine: "model" | "ocr";
  model?: string;
  tokenUsage: number;
};

async function modelImage(image: Buffer, width: number, height: number): Promise<OcclusionImageInput> {
  const scale = Math.min(1, MODEL_MAX_EDGE / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const canvas = createCanvas(w, h);
  const context = canvas.getContext("2d");
  context.fillStyle = "white";
  context.fillRect(0, 0, w, h);
  context.drawImage(await loadImage(image), 0, 0, w, h);
  let bytes = canvas.toBuffer("image/png");
  let mediaType: OcclusionImageInput["mediaType"] = "image/png";
  if (bytes.length > MODEL_MAX_BYTES) {
    bytes = canvas.toBuffer("image/jpeg", 88);
    mediaType = "image/jpeg";
  }
  return { mediaType, data: bytes.toString("base64"), width: w, height: h };
}

/**
 * Find the study labels on a diagram. OCR reads every word with an exact box,
 * then the occlusion model picks which words are labels (skipping titles,
 * captions and credits), joins multi-word and two-line labels and adds any
 * label OCR missed. Without a model key, or when the model call fails, it
 * falls back to OCR heuristics.
 */
export async function detectOcclusionRegions(
  image: Buffer,
  options: { keys: GenerationKeys; env?: Record<string, string | undefined> },
): Promise<OcclusionDetection> {
  const model = resolveOcclusionModel(options.keys, options.env);
  if (!model) {
    return { rects: await detectOcclusionRectsByOcr(image), engine: "ocr", tokenUsage: 0 };
  }

  try {
    const ocr = await recognizeOcrWords(image);
    if (!ocr) return { rects: [], engine: "ocr", tokenUsage: 0 };
    const input = await modelImage(image, ocr.width, ocr.height);
    const sx = input.width / ocr.width;
    const sy = input.height / ocr.height;
    const words: OcclusionOcrWord[] = ocr.words.map((word) => ({
      id: word.id,
      text: word.text,
      line: word.line,
      box: { x0: word.box.x0 * sx, y0: word.box.y0 * sy, x1: word.box.x1 * sx, y1: word.box.y1 * sy },
    }));
    const result = await pickOcclusionLabels(input, words, { model, keys: options.keys });
    return {
      rects: occlusionRectsFromLabels(result.labels, input),
      engine: "model",
      model: result.model,
      tokenUsage: result.tokenUsage,
    };
  } catch (error) {
    console.warn(
      "[occlusion] model detection failed, using OCR heuristics:",
      error instanceof Error ? error.message : error,
    );
    return { rects: await detectOcclusionRectsByOcr(image), engine: "ocr", tokenUsage: 0 };
  }
}
